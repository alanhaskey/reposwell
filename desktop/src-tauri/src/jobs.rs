//! Per-window request IDs. Dropping a running operation always removes its control handle.
use std::{collections::HashMap, future::Future, sync::Mutex};
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Kind {
    Research,
    Translation,
    Download,
    Engine,
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum Status {
    Running,
    Paused,
    Cancelled,
    Saving,
    Finished,
}
type Key = (Kind, u64);
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<Key, watch::Sender<Status>>>);
pub struct Job<'a> {
    jobs: &'a Jobs,
    key: Key,
    rx: watch::Receiver<Status>,
}
impl Jobs {
    pub fn active(&self) -> bool {
        !self.0.lock().unwrap().is_empty()
    }
    pub fn start(&self, kind: Kind, id: u64) -> Result<Job<'_>, String> {
        let key = (kind, id);
        let mut map = self.0.lock().unwrap();
        if map.contains_key(&key) {
            return Err("任务已在运行".into());
        }
        let (tx, rx) = watch::channel(Status::Running);
        map.insert(key, tx);
        Ok(Job {
            jobs: self,
            key,
            rx,
        })
    }
    // Cancellation and the decision to publish a verified file share one lock.
    pub fn cancel_download(&self, id: u64) -> bool {
        let map = self.0.lock().unwrap();
        let Some(tx) = map.get(&(Kind::Download, id)) else {
            return false;
        };
        if *tx.borrow() != Status::Running {
            return false;
        }
        tx.send_replace(Status::Cancelled);
        true
    }
    pub fn cancel(&self, kind: Kind, id: u64) -> bool {
        let map = self.0.lock().unwrap();
        let Some(tx) = map.get(&(kind, id)) else {
            return false;
        };
        if *tx.borrow() != Status::Running {
            return false;
        }
        tx.send_replace(Status::Cancelled);
        true
    }
    pub fn control(&self, kind: Kind, id: u64, action: &str) -> Result<(), String> {
        let status = match action {
            "pause" if kind == Kind::Translation => Status::Paused,
            "resume" if kind == Kind::Translation => Status::Running,
            "cancel" if kind != Kind::Download => Status::Cancelled,
            _ => return Err("无效的任务操作".into()),
        };
        if let Some(tx) = self.0.lock().unwrap().get(&(kind, id)) {
            if *tx.borrow() != Status::Cancelled {
                tx.send_replace(status);
            }
        }
        Ok(())
    }
}
impl Job<'_> {
    pub fn begin_save(&self) -> Result<(), String> {
        let map = self.jobs.0.lock().unwrap();
        let tx = map.get(&self.key).ok_or("任务已结束")?;
        if self.key.0 != Kind::Download || *tx.borrow() != Status::Running {
            return Err("下载已取消".into());
        }
        tx.send_replace(Status::Saving);
        Ok(())
    }
    // Once the command resolves, late cancellation cannot override the outcome.
    pub fn finish_download(&self, result: Result<String, String>) -> Result<String, String> {
        self.finish(result)
    }
    // Same publication boundary for commands whose success value is not a file name.
    pub fn finish<T>(&self, result: Result<T, String>) -> Result<T, String> {
        let map = self.jobs.0.lock().unwrap();
        let tx = map.get(&self.key).ok_or("任务已结束")?;
        if tx.send_replace(Status::Finished) == Status::Cancelled {
            Err("下载已取消".into())
        } else {
            result
        }
    }
    pub fn running(&self) -> bool {
        *self.rx.borrow() == Status::Running
    }
    pub async fn ready(&self) -> Result<(), String> {
        let mut rx = self.rx.clone();
        loop {
            let status = *rx.borrow_and_update();
            match status {
                Status::Running | Status::Saving | Status::Finished => return Ok(()),
                Status::Cancelled => return Err("任务已取消".into()),
                Status::Paused => rx.changed().await.map_err(|_| "任务已结束")?,
            }
        }
    }
    pub async fn run<T>(
        &self,
        future: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let mut rx = self.rx.clone();
        tokio::select! { biased;
            _ = rx.wait_for(|s| *s == Status::Cancelled) => Err("任务已取消".into()),
            result = future => result,
        }
    }
}
impl Drop for Job<'_> {
    fn drop(&mut self) {
        self.jobs.0.lock().unwrap().remove(&self.key);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn pause_cancel_and_cleanup_are_isolated() {
        let jobs = Jobs::default();
        let tr = jobs.start(Kind::Translation, 4).unwrap();
        let ask = jobs.start(Kind::Research, 4).unwrap();
        assert!(jobs.start(Kind::Research, 4).is_err());
        jobs.control(Kind::Translation, 4, "pause").unwrap();
        tokio::select! {biased; _=tr.ready()=>panic!("not paused"), _=tokio::task::yield_now()=>{}}
        ask.ready().await.unwrap();
        jobs.control(Kind::Research, 4, "cancel").unwrap();
        assert!(ask.run::<()>(std::future::pending()).await.is_err());
        jobs.control(Kind::Translation, 4, "resume").unwrap();
        tr.ready().await.unwrap();
        drop(ask);
        assert!(jobs.start(Kind::Research, 4).is_ok());
    }
}
