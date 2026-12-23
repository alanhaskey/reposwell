//! Locally retained 问项目 conversations. This data is deliberately separate
//! from both the time-limited cache and the explicitly saved research samples.
use super::*;

const MAX_THREAD_KEY: usize = 1024;
const MAX_THREAD_BYTES: usize = 2_000_000;

pub(super) fn migrate(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS research_threads(
      k TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL DEFAULT(unixepoch()));",
    )
}

impl Store {
    pub fn research_threads(&self) -> Result<Vec<Value>, String> {
        let c = self.0.lock().unwrap();
        let mut query = c
            .prepare("SELECT k,data FROM research_threads ORDER BY updated,k")
            .map_err(sql)?;
        let mut rows = query.query([]).map_err(sql)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(sql)? {
            let key: String = row.get(0).map_err(sql)?;
            let data: String = row.get(1).map_err(sql)?;
            if let Ok(data) = serde_json::from_str::<Value>(&data) {
                out.push(json!({"key":key,"data":data}));
            }
        }
        Ok(out)
    }

    pub fn save_research_thread(&self, key: &str, data: &Value) -> Result<(), String> {
        if key.is_empty() || key.len() > MAX_THREAD_KEY || key.chars().any(char::is_control) {
            return Err("问项目对话标识无效".into());
        }
        let turns = data
            .get("turns")
            .and_then(Value::as_array)
            .ok_or_else(|| "问项目对话格式无效".to_string())?;
        if turns.len() > 24 {
            return Err("问项目对话过长，无法保存".into());
        }
        let encoded = serde_json::to_string(data).map_err(|_| "问项目对话格式无效".to_string())?;
        if encoded.len() > MAX_THREAD_BYTES {
            return Err("问项目对话超过 2 MB，无法保存".into());
        }
        self.0
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO research_threads(k,data,updated) VALUES(?,?,unixepoch())
                 ON CONFLICT(k) DO UPDATE SET data=excluded.data,updated=excluded.updated",
                [key, encoded.as_str()],
            )
            .map_err(sql)?;
        Ok(())
    }

    pub fn delete_research_thread(&self, key: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute("DELETE FROM research_threads WHERE k=?", [key])
            .map_err(sql)?;
        Ok(())
    }

    pub fn research_thread_summary(&self) -> Result<(i64, i64), String> {
        self.0
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*),COALESCE(SUM(LENGTH(CAST(data AS BLOB))),0) FROM research_threads",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(sql)
    }

    pub fn clear_research_threads(&self) -> Result<usize, String> {
        self.0
            .lock()
            .unwrap()
            .execute("DELETE FROM research_threads", [])
            .map_err(sql)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threads_are_kept_until_deleted_and_never_expire_with_the_cache() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        assert!(db.research_threads().unwrap().is_empty());
        let data =
            json!({"v":1,"turns":[{"question":"问","answer":"答"}],"dshSession":"s-1","wide":true});
        db.save_research_thread("repo/main/sha", &data).unwrap();
        db.save_research_thread("repo/main/sha", &data).unwrap();
        assert_eq!(db.research_threads().unwrap().len(), 1);
        assert_eq!(db.research_threads().unwrap()[0]["data"], data);
        assert_eq!(db.research_thread_summary().unwrap().0, 1);
        db.prune();
        assert_eq!(db.research_threads().unwrap().len(), 1);
        db.delete_research_thread("repo/main/sha").unwrap();
        assert!(db.research_threads().unwrap().is_empty());
        db.save_research_thread("a", &json!({"turns":[]})).unwrap();
        db.save_research_thread("b", &json!({"turns":[]})).unwrap();
        assert_eq!(db.clear_research_threads().unwrap(), 2);
        assert_eq!(db.research_thread_summary().unwrap(), (0, 0));
    }

    #[test]
    fn invalid_or_oversized_threads_are_rejected() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        assert!(db.save_research_thread("", &json!({"turns":[]})).is_err());
        assert!(db.save_research_thread("ok", &json!({"turns":{}})).is_err());
        let too_many = json!({"turns": (0..25).map(|_| json!({})).collect::<Vec<_>>()});
        assert!(db.save_research_thread("ok", &too_many).is_err());
        let big =
            json!({"turns":[{"question":"x".repeat(1_000_000),"answer":"y".repeat(1_100_000)}]});
        assert!(db.save_research_thread("ok", &big).is_err());
        assert!(db.research_threads().unwrap().is_empty());
    }
}
