//! Pending turns exist only in process memory. IPC accepts an opaque handle, not arbitrary text.
use super::*;
use std::{collections::VecDeque, sync::Mutex};
struct Sample {
    id: String,
    question: String,
    answer: String,
    status: String,
    at: Instant,
}
#[derive(Default)]
pub(crate) struct Pending(Mutex<VecDeque<Sample>>);
impl Pending {
    pub fn discard(&self) {
        self.0.lock().unwrap().clear();
    }
    pub(super) fn attach(&self, db: &Store, question: &str, result: &mut Value) {
        let Some(id) = db.sample_id() else { return };
        let mut list = self.0.lock().unwrap();
        if list.len() >= 64 {
            list.pop_front();
        }
        list.push_back(Sample {
            id: id.clone(),
            question: scrub(question, 4000),
            answer: scrub(text(result, "answer"), 16000),
            status: text(result, "status").to_string(),
            at: Instant::now(),
        });
        result["sampleId"] = json!(id);
    }
    fn save(&self, db: &Store, id: &str) -> Result<(), String> {
        let mut list = self.0.lock().unwrap();
        list.retain(|s| s.at.elapsed() < Duration::from_secs(24 * 3600));
        let sample = list
            .iter()
            .find(|s| s.id == id)
            .ok_or("本轮问答已失效，请重新提问")?;
        db.store_sample(id, &sample.question, &sample.answer, &sample.status)
    }
}
fn scrub(s: &str, n: usize) -> String {
    use std::sync::OnceLock;
    static REDACT: OnceLock<regex::Regex> = OnceLock::new();
    let re=REDACT.get_or_init(||regex::Regex::new(r"(?is)```.*?(?:```|$)|https?://\S+|[\w.+-]+@[\w.-]+\.\w+|/Users/[^\s]+|(?:authorization|token|密钥|密码)\s*[:=：]\s*\S+").unwrap());
    clip(&re.replace_all(&clean_code(s), "[已隐藏]"), n)
}
#[tauri::command]
pub fn save_research_sample(app: State<'_, App>, sample_id: String) -> Result<(), String> {
    app.samples.save(&app.db, &sample_id)
}
#[tauri::command]
pub fn remove_research_sample(app: State<'_, App>, sample_id: String) -> Result<(), String> {
    app.db.delete_samples(Some(&sample_id))
}
#[tauri::command]
pub fn clear_research_samples(app: State<'_, App>) -> Result<(), String> {
    app.db.delete_samples(None)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn samples_do_not_accept_forged_handles_or_direct_request_payloads() {
        let db = Store::open(std::path::Path::new(":memory:")).unwrap();
        let queue = Pending::default();
        let mut result = json!({"answer":"参考 a@example.invalid\n```code```","status":"partial","files":["extra.rs"],"citations":[{"quote":"hidden"}]});
        queue.attach(&db, "示例问题\napi_key=local-only", &mut result);
        let id = text(&result, "sampleId");
        assert_eq!(id.len(), 32);
        assert!(queue.save(&db, "unknown").is_err());
        queue.save(&db, id).unwrap();
        {
            let list = queue.0.lock().unwrap();
            assert!(!list[0].question.contains("local-only"));
            assert!(!list[0].answer.contains("example"));
            assert!(!list[0].answer.contains("code"));
        }
        queue.discard();
        assert!(queue.save(&db, id).is_err());
    }
}
