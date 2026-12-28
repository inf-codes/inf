use super::*;
use tokio::sync::OwnedSemaphorePermit;

struct Receipt {
    fingerprint: String,
    generation: String,
}

struct Cached {
    receipt: Receipt,
    status: String,
    suggestion: Option<String>,
}

struct Input {
    source: Source,
    receipt: Receipt,
}

fn failed(_: rusqlite::Error) -> ActionError {
    ActionError::Failed
}

impl Source {
    fn lookup(&self, db: &Connection) -> rusqlite::Result<Option<Cached>> {
        db.query_row(
            "SELECT fingerprint,generation,status,suggestion FROM composer_predictions
             WHERE chat=?1 AND source=?2",
            params![self.chat, self.key()],
            |row| {
                Ok(Cached {
                    receipt: Receipt {
                        fingerprint: row.get(0)?,
                        generation: row.get(1)?,
                    },
                    status: row.get(2)?,
                    suggestion: row.get(3)?,
                })
            },
        )
        .optional()
    }

    fn current(&self, host: &Host, state: &State) -> bool {
        Self::read(host, state, &self.chat).ok().flatten().as_ref() == Some(self)
    }
}

impl Predictions {
    fn paused(&self, host: &Host, state: &State, source: &Source, ahead: usize) -> bool {
        self.runtime.blocked(host, state, &source.chat).is_some()
            || (ahead > 0
                && self
                    .runtime
                    .limits
                    .wait(
                        host,
                        state.running.len() + ahead,
                        state.forks.len(),
                        &source.turn,
                    )
                    .is_some())
    }

    pub(super) fn request(self: &Arc<Self>, host: &Host, target: Target, op: Operation) -> Outcome {
        target.validate(&op)?;
        let mut interests = self.interests.lock().expect("prediction jobs");
        if let Some(request) = target.request_id.as_ref()
            && interests.cancelled.iter().any(|entry| {
                entry.id == target.id
                    && entry.request_id == *request
                    && target.scope.as_ref() == Some(&entry.scope)
            })
        {
            return Ok(json!({"status":"cancelled"}));
        }
        let jobs = &mut interests.active;
        let state = self.runtime.state.lock().expect("provider state");
        let Some(source) = Source::read(host, &state, &target.id)? else {
            return Ok(json!({"status":"idle"}));
        };
        source.check(&target)?;
        let cached = self
            .runtime
            .store
            .with_connection(|db| source.lookup(db))
            .map_err(failed)?;
        if !source.current(host, &state) {
            return Err(ActionError::Unavailable);
        }
        if let Some(expected) = &target.generation
            && cached.as_ref().map(|row| &row.receipt.generation) != Some(expected)
        {
            return Err(ActionError::Unavailable);
        }
        if let Some(row) = &cached {
            let generation = &row.receipt.generation;
            if op == Operation::Dismiss {
                let result = self.finish(host, &state, &source, &row.receipt, "dismissed", None)?;
                jobs.remove(&target.id);
                return Ok(result);
            }
            if let Some(job) = jobs
                .get_mut(&target.id)
                .filter(|job| job.source == source && &job.generation == generation)
            {
                if let Some(request) = target.request_id {
                    if job.readers.len() >= 32 && !job.readers.contains(&request) {
                        return Err(ActionError::Busy);
                    }
                    job.readers.insert(request);
                }
                return Ok(source.response("generating", Some(generation), None));
            }
            if op != Operation::Regenerate {
                let text = row
                    .suggestion
                    .as_deref()
                    .filter(|text| row.status == "ready" && context::usable(text));
                return Ok(source.response(&row.status, Some(generation), text));
            }
        }
        if op == Operation::Show {
            return Ok(source.response("idle", None, None));
        }

        // Predictions cannot jump ahead of a queued turn or start during a pause.
        if self.paused(host, &state, &source, jobs.len()) {
            return Ok(source.response("paused", None, None));
        }
        let handle = Handle::try_current().map_err(|_| ActionError::Unavailable)?;
        let permit = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| ActionError::Busy)?;
        let key = source.key();
        let fingerprint = cached
            .as_ref()
            .map(|row| row.receipt.fingerprint.clone())
            .unwrap_or_default();
        let generation = random_id()?;
        // A crash cannot tell us whether the provider billed this request.
        // Persist a cancellation before starting I/O and replace it only on a
        // definite result or an explicit, generation-matched regeneration.
        if let Some(old) = cached {
            self.runtime
                .store
                .update_with_tx(host, ID, |settings: &mut Settings, tx| {
                    let changed = tx
                        .execute(
                            "UPDATE composer_predictions
                             SET generation=?1,status='cancelled',suggestion=NULL
                             WHERE chat=?2 AND source=?3 AND fingerprint=?4 AND generation=?5",
                            params![
                                generation,
                                source.chat,
                                key,
                                fingerprint,
                                old.receipt.generation
                            ],
                        )
                        .map_err(failed)?;
                    if changed != 1 {
                        return Err(ActionError::Unavailable);
                    }
                    settings.change += 1;
                    settings.changed_generation = Some(old.receipt.generation);
                    Ok(Value::Null)
                })?;
        } else {
            // The first claim has no public result to invalidate. A no-op
            // snapshot would skip committing this private transaction.
            let claimed = self
                .runtime
                .store
                .with_connection(|db| {
                    db.execute(
                        "INSERT INTO composer_predictions(chat,source,fingerprint,generation,status)
                         SELECT ?1,?2,'',?3,'cancelled' WHERE EXISTS(
                           SELECT 1 FROM chat_messages
                           WHERE chat_id=?1 AND id=?4 AND role='assistant' AND turn_id=?5
                         ) ON CONFLICT(chat,source) DO NOTHING",
                        params![source.chat, key, generation, source.message, source.turn],
                    )
                })
                .map_err(failed)?;
            if claimed != 1 {
                return Ok(source.response("idle", None, None));
            }
        }
        let (cancel, stopped) = oneshot::channel();
        jobs.insert(
            source.chat.clone(),
            Job {
                source: source.clone(),
                generation: generation.clone(),
                readers: BTreeSet::from([target.request_id.unwrap_or_else(|| generation.clone())]),
                _cancel: cancel,
            },
        );
        let result = source.response("generating", Some(&generation), None);
        let input = Input {
            source,
            receipt: Receipt {
                fingerprint,
                generation,
            },
        };
        handle.spawn(self.clone().run(input, permit, stopped));
        Ok(result)
    }

    // Reserve before reading history so even a same-length edit invalidates
    // the job. Keep extraction and redaction off the synchronous RPC path and
    // outside both the provider lock and the lock protecting cancellations.
    async fn prepare(&self, input: &mut Input) -> Result<Option<String>, ActionError> {
        let store = self.runtime.store.clone();
        let source = input.source.clone();
        let prepared = tokio::task::spawn_blocking(move || {
            let history = store
                .with_connection(|db| context::history(db, &source.chat, &source.turn))
                .map_err(failed)?;
            Ok::<_, ActionError>(
                history
                    .filter(|history| history.last == source.message)
                    .and_then(|history| history.input(source.budget))
                    .map(|text| (context::key(&source.key(), &text), text)),
            )
        })
        .await
        .map_err(|_| ActionError::Failed)??;
        let Some((fingerprint, text)) = prepared else {
            return Ok(None);
        };
        let updated = self
            .runtime
            .store
            .with_connection(|db| {
                db.execute(
                    "UPDATE composer_predictions SET fingerprint=?1
                 WHERE chat=?2 AND generation=?3 AND fingerprint=?4",
                    params![
                        fingerprint,
                        input.source.chat,
                        input.receipt.generation,
                        input.receipt.fingerprint
                    ],
                )
            })
            .map_err(failed)?;
        if updated != 1 {
            return Err(ActionError::Unavailable);
        }
        input.receipt.fingerprint = fingerprint;
        Ok(Some(text))
    }

    async fn run(
        self: Arc<Self>,
        mut input: Input,
        _permit: OwnedSemaphorePermit,
        mut stopped: oneshot::Receiver<()>,
    ) {
        let prepared = tokio::select! {
            biased;
            _ = &mut stopped => return,
            result = self.prepare(&mut input) => result,
        };
        let weak = &self.runtime.limits.connection().0;
        let Some(mut updates) = weak.upgrade().map(|host| host.subscribe()) else {
            return;
        };
        let stale = async {
            // Message changes invalidate the reservation even when the last
            // turn and the message count happen to match.
            if !self
                .runtime
                .store
                .with_connection(|db| input.source.lookup(db))
                .ok()
                .flatten()
                .is_some_and(|row| row.receipt.generation == input.receipt.generation)
            {
                return;
            }
            loop {
                let current = weak.upgrade().is_some_and(|host| {
                    // Give agent turns priority. When a limit shrinks, all
                    // workers agree on the same ordering of remaining chats.
                    let interests = self.interests.lock().expect("prediction jobs");
                    let Some(rank) = interests
                        .active
                        .values()
                        .position(|job| job.generation == input.receipt.generation)
                    else {
                        return false;
                    };
                    let state = self.runtime.state.lock().expect("provider state");
                    input.source.current(&host, &state)
                        && !self.paused(&host, &state, &input.source, rank)
                });
                if !current || updates.changed().await.is_err() {
                    return;
                }
            }
        };
        let produce = async {
            match prepared {
                Ok(Some(text)) => {
                    worker::complete(&self.runtime, &input.source.selection, &text).await
                }
                // There may be no safe, usable exchange. Cache this outcome
                // without ever contacting the selected provider.
                Ok(None) => Some("NONE".to_owned()),
                Err(_) => None,
            }
        };
        let response = tokio::select! {
            biased;
            _ = stopped => return,
            _ = stale => None,
            result = produce => Some(result),
        };
        let mut interests = self.interests.lock().expect("prediction jobs");
        let jobs = &mut interests.active;
        if !jobs
            .get(&input.source.chat)
            .is_some_and(|job| job.generation == input.receipt.generation)
        {
            return;
        }
        jobs.remove(&input.source.chat);
        let Some(host) = weak.upgrade() else { return };
        let state = self.runtime.state.lock().expect("provider state");
        let (status, text) = match &response {
            None => ("cancelled", None),
            Some(Some(value)) if value == "NONE" => ("abstained", None),
            Some(Some(value)) if context::usable(value) => ("ready", Some(value.as_str())),
            _ => ("error", None),
        };
        let _ = self.finish(&host, &state, &input.source, &input.receipt, status, text);
    }

    fn finish(
        &self,
        host: &Host,
        state: &State,
        source: &Source,
        receipt: &Receipt,
        status: &str,
        text: Option<&str>,
    ) -> Outcome {
        self.runtime
            .store
            .update_with_tx(host, ID, |settings: &mut Settings, tx| {
                if !source.current(host, state) {
                    return Err(ActionError::Unavailable);
                }
                let changed = tx
                    .execute(
                        "UPDATE composer_predictions SET status=?1,suggestion=?2
                         WHERE chat=?3 AND fingerprint=?4 AND generation=?5",
                        params![
                            status,
                            text,
                            source.chat,
                            receipt.fingerprint,
                            receipt.generation
                        ],
                    )
                    .map_err(failed)?;
                if changed != 1 {
                    return Err(ActionError::Unavailable);
                }
                settings.change += 1;
                settings.changed_generation = Some(receipt.generation.clone());
                Ok(source.response(status, Some(&receipt.generation), text))
            })
    }
}
