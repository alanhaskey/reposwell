//! Keep the snapshot and the corresponding inbox entries atomic. Provider is part of every identity.
use super::*;
use crate::watch::{Activity, Notice, Options, Report};
use std::collections::BTreeMap;

pub(super) fn migrate(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS watch_state(
    provider TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, sources INTEGER NOT NULL,
    snapshot TEXT, checked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(provider,name));
 CREATE TABLE IF NOT EXISTS notices(
    id INTEGER PRIMARY KEY AUTOINCREMENT,provider TEXT NOT NULL,name TEXT NOT NULL COLLATE NOCASE,
    kind TEXT NOT NULL,detail TEXT NOT NULL, fingerprint TEXT NOT NULL,
    created INTEGER NOT NULL DEFAULT (unixepoch()),seen INTEGER NOT NULL DEFAULT 0,
    UNIQUE(provider,name,kind,fingerprint));
 CREATE INDEX IF NOT EXISTS notice_unread ON notices(seen,id);
 CREATE TRIGGER IF NOT EXISTS unwatch_gitee_bookmark AFTER UPDATE OF saved ON library
 WHEN OLD.saved=1 AND NEW.saved=0 BEGIN
   DELETE FROM watch_state WHERE name=NEW.name AND provider='gitee';
 END;
 CREATE TRIGGER IF NOT EXISTS unwatch_bookmark AFTER UPDATE OF saved ON library
 WHEN OLD.saved=1 AND NEW.saved=0 BEGIN
   UPDATE watch_state SET sources=sources & ~1 WHERE name=NEW.name AND provider='github';
   DELETE FROM watch_state WHERE sources=0 AND provider='github';
 END;",
    )
}
fn insert(tx: &Connection, event: &Notice) -> rusqlite::Result<bool> {
    let added = tx.execute(
        "INSERT OR IGNORE INTO notices(provider,name,kind,detail,fingerprint) VALUES (?,?,?,?,?)",
        params![
            event.provider,
            event.name,
            event.kind,
            event.detail,
            event.fingerprint
        ],
    )?;
    Ok(added != 0)
}
impl Store {
    pub fn options(&self) -> Options {
        serde_json::from_str(&self.pref("watch_options", "{}")).unwrap_or_default()
    }
    pub fn report(&self) -> Report {
        serde_json::from_str(&self.pref("watch_report", "{}")).unwrap_or_default()
    }
    pub fn save_options(&self, next: &Options) -> Result<(), String> {
        next.validate()?;
        let prev = self.options();
        let mut c = self.0.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        if prev.saved != next.saved || prev.stars != next.stars || prev.enabled != next.enabled {
            let keep = if next.enabled {
                next.saved as u8 + 2 * next.stars as u8
            } else {
                0
            };
            tx.execute(
                "UPDATE watch_state SET sources=sources & ? WHERE provider IN ('github','gitee')",
                [keep],
            )
            .map_err(sql)?;
            tx.execute(
                "DELETE FROM watch_state WHERE provider IN ('github','gitee') AND sources=0",
                [],
            )
            .map_err(sql)?;
        }
        // Forget only re-enabled signals. Muting pushes must not hide a release in the same interval.
        for (enabled, field) in [
            (!prev.releases && next.releases, "$.published"),
            (!prev.archived && next.archived, "$.archived"),
            (!prev.pushes && next.pushes, "$.pushed"),
        ] {
            if enabled {
                tx.execute("UPDATE watch_state SET snapshot=json_remove(snapshot, ?), checked=0 WHERE provider IN ('github','gitee') AND snapshot IS NOT NULL", [field]).map_err(sql)?;
            }
        }
        if prev.hot != next.hot || prev.threshold != next.threshold || prev.enabled != next.enabled
        {
            tx.execute("DELETE FROM prefs WHERE k='github_hot_baseline'", [])
                .map_err(sql)?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO prefs VALUES('watch_options',?)",
            [json!(next).to_string()],
        )
        .map_err(sql)?;
        if prev != *next {
            tx.execute("DELETE FROM prefs WHERE k='watch_due'", [])
                .map_err(sql)?;
        }
        tx.commit().map_err(sql)
    }
    pub fn due(&self) -> i64 {
        self.pref("watch_due", "0").parse().unwrap_or_default()
    }
    pub fn saved_names(&self) -> Result<Vec<String>, String> {
        let c = self.0.lock().unwrap();
        let mut q = c
            .prepare("SELECT name FROM library WHERE saved=1")
            .map_err(sql)?;
        let rows = q
            .query_map([], |r| r.get(0))
            .map_err(sql)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql)?;
        Ok(rows)
    }
    pub fn unstar_watch(&self, name: Option<&str>) -> Result<(), String> {
        let mut c = self.0.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        tx.execute("UPDATE watch_state SET sources=sources & ~2 WHERE provider='github' AND (?1 IS NULL OR name=?1)",[name]).map_err(sql)?;
        tx.execute(
            "DELETE FROM watch_state WHERE provider='github' AND sources=0",
            [],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)
    }
    // Missing stars after a failed sync must not be mistaken for an empty list.
    pub fn reconcile(
        &self,
        platform: Platform,
        names: &BTreeMap<String, u8>,
        stars_complete: bool,
    ) -> Result<Vec<String>, String> {
        let key = platform.key();
        let mut c = self.0.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        let old = {
            let mut stmt = tx
                .prepare("SELECT name,sources,checked FROM watch_state WHERE provider=?")
                .map_err(sql)?;
            let rows = stmt
                .query_map([key], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        (r.get::<_, u8>(1)?, r.get::<_, i64>(2)?),
                    ))
                })
                .map_err(sql)?
                .collect::<Result<BTreeMap<_, _>, _>>()
                .map_err(sql)?;
            rows
        };
        for (name, (sources, _)) in &old {
            let keep = if stars_complete { 0 } else { sources & 2 };
            let current = names.get(name).copied().unwrap_or(0) | keep;
            if current == 0 {
                tx.execute(
                    "DELETE FROM watch_state WHERE provider=? AND name=?",
                    [key, name],
                )
                .map_err(sql)?;
            } else if *sources != current {
                tx.execute(
                    "UPDATE watch_state SET sources=? WHERE provider=? AND name=?",
                    params![current, key, name],
                )
                .map_err(sql)?;
            }
        }
        for (name, source) in names {
            if !old.contains_key(name) {
                tx.execute(
                    "INSERT OR IGNORE INTO watch_state(provider,name,sources) VALUES (?,?,?)",
                    params![key, name, source],
                )
                .map_err(sql)?;
            }
        }
        tx.commit().map_err(sql)?;
        let mut order = names.keys().cloned().collect::<Vec<_>>();
        order.sort_by_key(|key| old.get(key).map(|r| r.1).unwrap_or(0));
        Ok(order)
    }
    pub fn failed_attempt(&self, name: &str) -> Result<(), String> {
        // Keep the last successful snapshot, but rotate past unavailable repositories.
        self.0
            .lock()
            .unwrap()
            .execute(
                "UPDATE watch_state SET checked=unixepoch() WHERE provider=? AND name=?",
                [Repo::parse(name)?.platform.key(), name],
            )
            .map_err(sql)?;
        Ok(())
    }
    pub fn observe(
        &self,
        name: &str,
        next: &Activity,
        options: &Options,
    ) -> Result<Vec<Notice>, String> {
        let mut c = self.0.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        let old: Option<Option<String>> = tx
            .query_row(
                "SELECT snapshot FROM watch_state WHERE provider=? AND name=?",
                [Repo::parse(name)?.platform.key(), name],
                |r| r.get(0),
            )
            .optional()
            .map_err(sql)?;
        let Some(snapshot) = old else {
            return Ok(vec![]);
        };
        let mut added = vec![];
        if let Some(prev) = snapshot.and_then(|s| serde_json::from_str(&s).ok()) {
            for event in next.changes(name, &prev, options) {
                if insert(&tx, &event).map_err(sql)? {
                    added.push(event)
                }
            }
        }
        tx.execute(
            "UPDATE watch_state SET snapshot=?,checked=unixepoch() WHERE provider=? AND name=?",
            params![
                json!(next).to_string(),
                Repo::parse(name)?.platform.key(),
                name
            ],
        )
        .map_err(sql)?;
        if !added.is_empty() {
            tx.execute(
                // Expire the 30-minute display cache without breaking pending translations or summaries.
                "UPDATE cache SET at=min(at,unixepoch()-1801) WHERE k IN (?,?)",
                params![format!("repo:1:{name}"), format!("releases:2:{name}")],
            )
            .map_err(sql)?;
        }
        tx.commit().map_err(sql)?;
        Ok(added)
    }
    pub fn observe_hot(
        &self,
        rows: &[Value],
        threshold: u64,
        day: &str,
    ) -> Result<Vec<Notice>, String> {
        let mut c = self.0.lock().unwrap();
        let tx = c.transaction().map_err(sql)?;
        let before: Option<String> = tx
            .query_row(
                "SELECT v FROM prefs WHERE k='github_hot_baseline'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(sql)?;
        let prev = before.and_then(|s| serde_json::from_str::<BTreeMap<String, u64>>(&s).ok());
        let mut now = BTreeMap::new();
        for r in rows {
            let name = text(r, "name").to_lowercase();
            if github::valid(&name) {
                if let Some(n) = r["growth"].as_u64() {
                    now.insert(name, n);
                }
            }
        }
        if now.is_empty() {
            return Err("日榜缺少有效增量，已保留上次数据".into());
        }
        let mut added = vec![];
        if let Some(prev) = prev {
            let mut top = now
                .iter()
                .filter(|(name, n)| {
                    **n >= threshold && prev.get(*name).copied().unwrap_or(0) < threshold
                })
                .collect::<Vec<_>>();
            top.sort_by_key(|(_, n)| std::cmp::Reverse(**n));
            for (name, n) in top.into_iter().take(3) {
                let event = Notice::project(
                    name,
                    "hot",
                    format!("GitHub 日榜 · 今日新增 {n} 星"),
                    day.to_owned(),
                );
                if insert(&tx, &event).map_err(sql)? {
                    added.push(event)
                }
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO prefs VALUES('github_hot_baseline',?)",
            [json!(now).to_string()],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(added)
    }
    pub fn inbox(&self) -> Result<Value, String> {
        let c = self.0.lock().unwrap();
        let mut q = c.prepare(
            "SELECT id,provider,name,kind,detail,created,seen,CASE WHEN kind='release' THEN fingerprint END
             FROM notices ORDER BY seen ASC,id DESC LIMIT 200"
        ).map_err(sql)?;
        let items = q
            .query_map([], |r| {
                Ok(json!({
                    "id": r.get::<_,i64>(0)?,
                    "provider": r.get::<_,String>(1)?,
                    "name": r.get::<_,String>(2)?,
                    "kind": r.get::<_,String>(3)?,
                    "detail": r.get::<_,String>(4)?,
                    "created": r.get::<_,i64>(5)?,
                    "seen": r.get::<_,bool>(6)?,
                    "tag": r.get::<_,Option<String>>(7)?,
                }))
            })
            .map_err(sql)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql)?;
        let unread: i64 = c
            .query_row("SELECT COUNT(*) FROM notices WHERE seen=0", [], |r| {
                r.get(0)
            })
            .map_err(sql)?;
        Ok(json!({"items":items,"unread":unread}))
    }
    pub fn read_notices(&self, id: Option<i64>) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute(
                "UPDATE notices SET seen=1 WHERE seen=0 AND (?1 IS NULL OR id=?1)",
                [id],
            )
            .map_err(sql)?;
        Ok(())
    }
}
