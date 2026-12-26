use super::*;
mod notices;
mod samples;
mod threads;
use rusqlite::{params, Connection, OptionalExtension};
#[cfg(target_os = "macos")]
use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SERVICE: &str = "local.ga.github-assistant";
const KEY: &str = "model";
const TOKEN: &str = "github";
const GITEE_TOKEN: &str = "gitee";
const ENDPOINT: &str = "https://api.deepseek.com";
fn sql(_: rusqlite::Error) -> String {
    "本机数据库读写失败".into()
}
#[cfg(target_os = "macos")]
fn secret(key: &str) -> Result<String, String> {
    match get_generic_password(SERVICE, key) {
        Ok(bytes) => String::from_utf8(bytes).map_err(|_| "钥匙串内容无效".to_string()),
        Err(e) if e.code() == -25300 => Ok(String::new()),
        Err(_) => Err("无法读取登录钥匙串，请允许访问后重试".into()),
    }
}
#[cfg(not(target_os = "macos"))]
fn secret(key: &str) -> Result<String, String> {
    let entry = keyring::Entry::new(SERVICE, key)
        .map_err(|_| "系统凭据存储不可用，无法读取凭据".to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(value),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(_) => Err("无法读取系统凭据，请允许访问后重试".into()),
    }
}
#[cfg(target_os = "macos")]
fn put_secret(key: &str, value: &str) -> Result<(), String> {
    if value.is_empty() {
        match delete_generic_password(SERVICE, key) {
            Err(e) if e.code() != -25300 => return Err("清除钥匙串失败".into()),
            _ => (),
        }
    } else {
        set_generic_password(SERVICE, key, value.as_bytes()).map_err(|_| "无法保存到系统钥匙串")?;
    }
    Ok(())
}
#[cfg(not(target_os = "macos"))]
fn put_secret(key: &str, value: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, key)
        .map_err(|_| "系统凭据存储不可用，无法保存凭据".to_string())?;
    if value.is_empty() {
        match entry.delete_credential() {
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("清除系统凭据失败".into()),
            Ok(()) => Ok(()),
        }
    } else {
        entry
            .set_password(value)
            .map_err(|_| "无法保存到系统凭据存储".into())
    }
}
#[derive(Clone, Default)]
pub struct Config {
    pub token: String,
    pub github_epoch: u64,
    pub gitee_token: String,
    pub key: String,
    pub endpoint: String,
    pub model: String,
    pub fast: String,
}
/// One endpoint spelling for both settings persistence and the credential
/// verification path. No query strings, fragments or userinfo are allowed.
pub(crate) fn normalize_endpoint(value: &str) -> Result<String, String> {
    let base = value.trim().trim_end_matches('/');
    let url = reqwest::Url::parse(base).map_err(|_| "请填写有效的 HTTPS 接口地址")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("只接受 HTTPS 接口地址，不带查询参数或登录信息".into());
    }
    Ok(base.to_string())
}

// The in-memory generation cancels pagination on account changes, without rereading Keychain.
pub struct Store(Mutex<Connection>, Mutex<u64>, PathBuf);
impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let c = Connection::open(path)?;
        c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;
 CREATE TABLE IF NOT EXISTS prefs(k TEXT PRIMARY KEY, v TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY, response TEXT NOT NULL, at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS library(name TEXT PRIMARY KEY COLLATE NOCASE, card TEXT NOT NULL, viewed INTEGER NOT NULL, saved INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS stats(day TEXT, event TEXT, n INTEGER DEFAULT 0, total INTEGER DEFAULT 0, PRIMARY KEY(day,event));
 CREATE TABLE IF NOT EXISTS token_daily(
   day TEXT NOT NULL, task TEXT NOT NULL, model TEXT NOT NULL, fields INTEGER NOT NULL,
   n INTEGER NOT NULL, total INTEGER, input INTEGER, output INTEGER, hit INTEGER, miss INTEGER, reasoning INTEGER,
   PRIMARY KEY(day,task,model,fields));
 -- Older desktop builds share this database and only clear/prune stats.
 CREATE TRIGGER IF NOT EXISTS clear_token_day AFTER DELETE ON stats WHEN OLD.event='tokens'
 BEGIN DELETE FROM token_daily WHERE day=OLD.day; END;")?;
        // The comparison view is gone; discard its old aggregate event.
        c.execute("DELETE FROM stats WHERE event='compare'", [])?;
        notices::migrate(&c)?;
        samples::migrate(&c)?;
        threads::migrate(&c)?;
        Ok(Self(Mutex::new(c), Mutex::new(0), path.to_path_buf()))
    }
    pub fn database_path(&self) -> &Path {
        &self.2
    }
    pub fn cache_summary(&self) -> Result<(i64, i64), String> {
        self.0
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(LENGTH(CAST(response AS BLOB))),0) FROM cache",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(sql)
    }
    pub fn clear_cache(&self) -> Result<usize, String> {
        self.0
            .lock()
            .unwrap()
            .execute("DELETE FROM cache", [])
            .map_err(sql)
    }
    pub fn backup_to(&self, path: &Path) -> Result<(), String> {
        let c = self.0.lock().unwrap();
        c.backup(rusqlite::DatabaseName::Main, path, None)
            .map_err(|_| "无法创建本地备份".into())
    }
    pub fn restore_from(&self, path: &Path) -> Result<(), String> {
        let mut c = self.0.lock().unwrap();
        c.restore(
            rusqlite::DatabaseName::Main,
            path,
            None::<fn(rusqlite::backup::Progress)>,
        )
        .map_err(|_| "无法恢复本地备份".to_string())?;
        c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;")
            .map_err(sql)?;
        notices::migrate(&c).map_err(sql)?;
        samples::migrate(&c).map_err(sql)?;
        threads::migrate(&c).map_err(sql)?;
        Ok(())
    }
    fn pref(&self, key: &str, default: &str) -> String {
        self.0
            .lock()
            .unwrap()
            .query_row("SELECT v FROM prefs WHERE k=?", [key], |r| r.get(0))
            .optional()
            .ok()
            .flatten()
            .unwrap_or_else(|| default.into())
    }
    pub fn set(&self, key: &str, v: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute("INSERT OR REPLACE INTO prefs VALUES(?,?)", [key, v])
            .map_err(sql)?;
        Ok(())
    }
    // Serialize keychain reads with endpoint/key changes. No GitHub token is needed for balance.
    pub fn balance_key(&self) -> Result<String, String> {
        let _guard = self.1.lock().unwrap();
        let base = self.pref("endpoint", ENDPOINT);
        if !balance::supported(&base) {
            return Err("此接口暂不支持查询余额".into());
        }
        if self.pref("key_host", "") == base {
            let key = secret(KEY)?;
            if !key.is_empty() {
                return Ok(key);
            }
        }
        Err("请先保存模型 API Key".into())
    }
    pub fn config(&self, model: bool) -> Result<Config, String> {
        self.platform_config(Platform::Github, model)
    }
    pub fn platform_config(&self, platform: Platform, model: bool) -> Result<Config, String> {
        self.read_config(Some(platform), model)
    }
    pub fn model_config(&self, model: bool) -> Result<Config, String> {
        self.read_config(None, model)
    }
    pub fn github_current(&self, cfg: &Config) -> bool {
        cfg.github_epoch == *self.1.lock().unwrap()
    }
    fn read_config(&self, platform: Option<Platform>, model: bool) -> Result<Config, String> {
        let epoch = self.1.lock().unwrap();
        let base = self.pref("endpoint", ENDPOINT);
        let key = if model && self.pref("key_host", "") == base {
            secret(KEY)?
        } else {
            String::new()
        };
        let gitee_token =
            if platform == Some(Platform::Gitee) && self.pref("gitee_token", "0") == "1" {
                secret(GITEE_TOKEN)?
            } else {
                String::new()
            };
        let token = if platform == Some(Platform::Github) && self.pref("token", "0") == "1" {
            secret(TOKEN)?
        } else {
            String::new()
        };
        let model = self.pref("model", "deepseek-flash");
        let fast = self.pref("fast", "");
        let fast = if fast.is_empty() { model.clone() } else { fast };
        Ok(Config {
            token,
            github_epoch: *epoch,
            gitee_token,
            key,
            endpoint: base,
            model,
            fast,
        })
    }
    pub fn last_clone_folder(&self) -> String {
        self.pref("last_clone_folder", "")
    }
    pub fn set_last_clone_folder(&self, path: &str) -> Result<(), String> {
        self.set("last_clone_folder", path)
    }
    pub fn auto_intro(&self) -> bool {
        // 0.7.0 saved the opt-in default (0) even for unrelated settings edits. This
        // preference now governs display as well as generation; leave the old key for rollback.
        self.pref("chinese_intros", "1") == "1"
    }
    pub fn research_engine(&self) -> String {
        self.pref("research_engine", "builtin")
    }
    pub fn dsh_command(&self) -> String {
        self.pref("dsh_command", "")
    }
    pub fn codex_command(&self) -> String {
        self.pref("codex_command", "")
    }
    pub fn settings(&self) -> Value {
        let base = self.pref("endpoint", ENDPOINT);
        json!({
            "version":env!("CARGO_PKG_VERSION"),
            "os": platform::name(),
            "autoMedia":self.pref("auto_media","1")=="1", "autoIntro":self.auto_intro(),
            "autoRelease":self.pref("auto_release","1")=="1", "canQueryBalance":balance::supported(&base),
            "hasKey":self.pref("key_host","")==base, "endpoint":base,"model":self.pref("model","deepseek-flash"),
            "fast":self.pref("fast",""),"hasGiteeToken":self.pref("gitee_token","0")=="1",
            "hasToken":self.pref("token","0")=="1","metrics":self.pref("metrics","1")=="1",
            "researchEngine":self.research_engine(),"dshCommand":self.dsh_command(),"codexCommand":self.codex_command()
        })
    }
    pub fn local_summary(&self, name: &str) -> Option<String> {
        let card: String = self
            .0
            .lock()
            .ok()?
            .query_row("SELECT card FROM library WHERE name=?", [name], |row| {
                row.get(0)
            })
            .ok()?;
        let card: Value = serde_json::from_str(&card).ok()?;
        card["brief"]["summary"].as_str().map(str::to_owned)
    }
    pub fn save(&self, v: Value) -> Result<Value, String> {
        let mut epoch = self.1.lock().unwrap();
        let base = normalize_endpoint(v["endpoint"].as_str().unwrap_or(ENDPOINT))?;
        let model = v["model"].as_str().unwrap_or("").trim();
        let fast = v["fast"].as_str().unwrap_or("").trim();
        if model.is_empty() || model.len() > 150 || fast.len() > 150 {
            return Err("请检查模型名".into());
        }
        if let Some(key) = v["key"].as_str() {
            let previous = self.pref("key_host", "");
            self.set("key_host", "")?;
            if let Err(error) = put_secret(KEY, key.trim()) {
                self.set("key_host", &previous)?;
                return Err(error);
            }
            self.set("key_host", if key.trim().is_empty() { "" } else { &base })?;
        } else if base != self.pref("endpoint", ENDPOINT) && self.pref("key_host", "") != "" {
            return Err("更换模型接口时请重新填写密钥或清除旧密钥".into());
        }
        if let Some(token) = v["token"].as_str() {
            put_secret(TOKEN, token.trim())?;
            *epoch += 1;
            self.unstar_watch(None)?;
            self.set("token", if token.trim().is_empty() { "0" } else { "1" })?;
        }
        if let Some(token) = v["giteeToken"].as_str() {
            put_secret(GITEE_TOKEN, token.trim())?;
            self.set(
                "gitee_token",
                if token.trim().is_empty() { "0" } else { "1" },
            )?;
        }
        self.set("endpoint", &base)?;
        self.set("model", model)?;
        self.set("fast", fast)?;
        for (field, key) in [
            ("autoRelease", "auto_release"),
            ("autoIntro", "chinese_intros"),
            ("autoMedia", "auto_media"),
        ] {
            if let Some(on) = v[field].as_bool() {
                self.set(key, if on { "1" } else { "0" })?;
            }
        }
        if let Some(engine) = v["researchEngine"].as_str() {
            if !matches!(engine, "builtin" | "dsh" | "codex") {
                return Err("无效的问项目引擎".into());
            }
            self.set("research_engine", engine)?;
        }
        if let Some(command) = v["dshCommand"].as_str() {
            let command = command.trim();
            if command.len() > 1024 || command.contains(['\n', '\r', '\0']) {
                return Err("请检查 DSH 可执行文件路径".into());
            }
            self.set("dsh_command", command)?;
        }
        if let Some(command) = v["codexCommand"].as_str() {
            let command = command.trim();
            if command.len() > 1024 || command.contains(['\n', '\r', '\0']) {
                return Err("请检查 Codex 可执行文件路径".into());
            }
            self.set("codex_command", command)?;
        }
        self.set("metrics", if v["metrics"] == false { "0" } else { "1" })?;
        Ok(self.settings())
    }
    pub fn cache(&self, key: &str, ttl: i64) -> Option<Value> {
        let data: String = self
            .0
            .lock()
            .ok()?
            .query_row(
                "SELECT response FROM cache WHERE k=? AND at>=unixepoch()-?",
                params![key, ttl],
                |r| r.get(0),
            )
            .ok()?;
        serde_json::from_str(&data).ok()
    }
    // One indexed lookup batch per list, without a separate SQLite query for every star.
    pub fn cached_texts(
        &self,
        keys: &[String],
        ttl: i64,
    ) -> rusqlite::Result<Vec<(usize, String)>> {
        if keys.is_empty() {
            return Ok(Vec::new());
        }
        let keys = json!(keys).to_string();
        let c = self.0.lock().unwrap();
        let mut query = c.prepare_cached(
            "SELECT input.key, cache.response FROM json_each(?1) input
             JOIN cache ON cache.k = input.value WHERE cache.at >= unixepoch() - ?2",
        )?;
        let mut hits = Vec::new();
        let mut rows = query.query(params![keys, ttl])?;
        while let Some(row) = rows.next()? {
            let raw: String = row.get(1)?;
            if let Ok(value) = serde_json::from_str::<String>(&raw) {
                hits.push((row.get(0)?, value));
            }
        }
        Ok(hits)
    }
    pub fn put(&self, key: &str, value: &Value) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute(
                "INSERT OR REPLACE INTO cache VALUES(?,?,unixepoch())",
                params![key, value.to_string()],
            )
            .map_err(sql)?;
        Ok(())
    }
    pub fn update_cached(&self, key: &str, v: &Value) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute(
                "UPDATE cache SET response=? WHERE k=?",
                params![v.to_string(), key],
            )
            .map_err(sql)?;
        Ok(())
    }
    pub fn invalidate(&self, key: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute("DELETE FROM cache WHERE k=?", [key])
            .map_err(sql)?;
        Ok(())
    }
    pub fn ensure_card(&self, info: &Value) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute(
                "INSERT OR IGNORE INTO library(name,card,viewed) VALUES(?,?,unixepoch())",
                params![text(info, "name"), Self::card(info)],
            )
            .map_err(sql)?;
        Ok(())
    }
    fn card(info: &Value) -> String {
        let mut card = info.clone();
        if let Some(m) = card.as_object_mut() {
            for key in ["readme", "files", "releases", "notes"] {
                m.remove(key);
            }
        }
        card.to_string()
    }
    pub fn remember(&self, info: &Value) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO library(name,card,viewed) VALUES(?,?,unixepoch())
             ON CONFLICT(name) DO UPDATE SET card=excluded.card,viewed=excluded.viewed",
                params![text(info, "name"), Self::card(info)],
            )
            .map_err(sql)?;
        Ok(())
    }
    pub fn bookmark(&self, name: &str, saved: bool) -> Result<(), String> {
        let n = self
            .0
            .lock()
            .unwrap()
            .execute(
                "UPDATE library SET saved=? WHERE name=?",
                params![saved, name],
            )
            .map_err(sql)?;
        if n == 0 {
            return Err("请等待基础档案加载完成".into());
        }
        Ok(())
    }
    pub fn library(&self) -> Result<Vec<Value>, String> {
        let c = self.0.lock().unwrap();
        let mut q = c
            .prepare("SELECT card,saved,viewed FROM library ORDER BY viewed DESC,rowid DESC")
            .map_err(sql)?;
        let list = q
            .query_map([], |r| {
                let s: String = r.get(0)?;
                let mut v: Value = serde_json::from_str(&s).unwrap_or(json!({}));
                v["saved"] = json!(r.get::<_, bool>(1)?);
                v["viewed"] = json!(r.get::<_, i64>(2)?);
                Ok(v)
            })
            .map_err(sql)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql)?;
        Ok(list)
    }
    pub fn stat(&self, key: &str, amount: u64) {
        if self.pref("metrics", "1") == "0" {
            return;
        }
        let _=self.0.lock().unwrap().execute("INSERT INTO stats VALUES(date('now','localtime'),?,1,?) ON CONFLICT(day,event) DO UPDATE SET n=n+1,total=total+excluded.total",params![key,amount]);
    }
    pub fn record_tokens(
        &self,
        task: model::Task,
        model: &str,
        usage: &Value,
    ) -> rusqlite::Result<()> {
        // Keep absent fields distinct from reported zeros, even within one day/model/task.
        let count = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
        let hit = count(&usage["prompt_cache_hit_tokens"])
            .or_else(|| count(&usage["prompt_tokens_details"]["cached_tokens"]));
        let miss = count(&usage["prompt_cache_miss_tokens"]);
        let input = count(&usage["prompt_tokens"]).or_else(|| hit?.checked_add(miss?));
        let output = count(&usage["completion_tokens"]);
        let total = count(&usage["total_tokens"]).or_else(|| input?.checked_add(output?));
        let miss = miss.or_else(|| input?.checked_sub(hit?));
        let reasoning = count(&usage["completion_tokens_details"]["reasoning_tokens"]);
        let fields = [total, input, output, hit, miss, reasoning]
            .iter()
            .fold(0, |mask, v| mask * 2 + i32::from(v.is_some()));
        let mut c = self.0.lock().unwrap();
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM prefs WHERE k='metrics' AND v='0')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(());
        }
        let day: String = tx.query_row("SELECT date('now','localtime')", [], |r| r.get(0))?;
        tx.execute("INSERT INTO stats VALUES(?,'tokens',1,?) ON CONFLICT(day,event) DO UPDATE SET n=n+1,total=total+excluded.total",params![day,total.unwrap_or(0)])?;
        tx.execute("INSERT INTO token_daily VALUES(?,?,?,?,1,?,?,?,?,?,?) ON CONFLICT(day,task,model,fields) DO UPDATE SET
           n=n+1,total=total+excluded.total,input=input+excluded.input,output=output+excluded.output,
           hit=hit+excluded.hit,miss=miss+excluded.miss,reasoning=reasoning+excluded.reasoning",
           params![day,task.label(),model,fields,total,input,output,hit,miss,reasoning])?;
        tx.commit()
    }
    pub fn token_rows(&self, days: u32) -> Result<Vec<Value>, String> {
        let c = self.0.lock().unwrap();
        let mut query = c
            .prepare(
                "SELECT day,task,model,n,total,input,output,hit,miss,reasoning
            FROM token_daily WHERE day>=date('now','localtime',?1) ORDER BY day DESC",
            )
            .map_err(sql)?;
        let mut out = Vec::new();
        let mut rows = query
            .query([format!("-{} days", days.clamp(1, 90) - 1)])
            .map_err(sql)?;
        while let Some(row) = rows.next().map_err(sql)? {
            let mut item = json!({"day":row.get::<_,String>(0).map_err(sql)?,"task":row.get::<_,String>(1).map_err(sql)?,"model":row.get::<_,Option<String>>(2).map_err(sql)?});
            for column in ["n", "total", "input", "output", "hit", "miss", "reasoning"] {
                item[column] = json!(row.get::<_, Option<i64>>(column).map_err(sql)?);
            }
            out.push(item);
        }
        Ok(out)
    }
    pub fn stats(&self, days: u32) -> Result<Value, String> {
        let c = self.0.lock().unwrap();
        let mut q = c
            .prepare(
                "SELECT event,SUM(n),SUM(total) FROM (
            SELECT day,event,n,total FROM stats WHERE event!='tokens'
            UNION ALL SELECT day,'tokens',n,COALESCE(total,0) FROM token_daily
        ) WHERE day>=date('now','localtime',?) GROUP BY event",
            )
            .map_err(sql)?;
        let mut out = json!({});
        let mut rows = q
            .query([format!("-{} days", days.clamp(1, 90) - 1)])
            .map_err(sql)?;
        while let Some(row) = rows.next().map_err(sql)? {
            let k: String = row.get(0).map_err(sql)?;
            out[k] = json!([
                row.get::<_, i64>(1).map_err(sql)?,
                row.get::<_, i64>(2).map_err(sql)?
            ]);
        }
        Ok(out)
    }
    pub fn clear_stats(&self) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .execute("DELETE FROM stats", [])
            .map_err(sql)?;
        Ok(())
    }
    pub fn prune(&self) {
        self.expire_samples();
        let _=self.0.lock().unwrap().execute_batch("DELETE FROM notices WHERE seen=1 AND created < unixepoch()-7776000; DELETE FROM stats WHERE day < date('now','localtime','-89 days'); DELETE FROM cache WHERE at < unixepoch()-7776000;");
    }
}
