// Per-destination state of a checklist snapshot upload (#269, #271): which peers still
// owe an application result, so one failed peer never hides another peer's success
// and an interrupted upload can be resumed after a restart.

const CHECKLIST_UPLOAD_PENDING: &str = "pending";
const CHECKLIST_UPLOAD_ACCEPTED: &str = "accepted";
const CHECKLIST_UPLOAD_REJECTED: &str = "rejected";

impl AppStateStore {
    fn initialize_checklist_upload_targets(connection: &Connection) -> Result<(), NodeError> {
        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS checklist_upload_targets (
                    checklist_uid TEXT NOT NULL,
                    destination_hex TEXT NOT NULL,
                    state TEXT NOT NULL,
                    updated_at_ms INTEGER NOT NULL,
                    PRIMARY KEY (checklist_uid, destination_hex)
                );",
            )
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))
    }

    /// Records that a snapshot upload was sent to these destinations and awaits their result.
    pub(crate) fn mark_checklist_upload_targets_pending(
        &self,
        checklist_uid: &str,
        destinations: &[String],
    ) -> Result<(), NodeError> {
        let connection = self.connect()?;
        for destination_hex in destinations {
            connection
                .execute(
                    "INSERT INTO checklist_upload_targets (checklist_uid, destination_hex, state, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(checklist_uid, destination_hex)
                     DO UPDATE SET state = excluded.state, updated_at_ms = excluded.updated_at_ms",
                    params![
                        checklist_uid,
                        destination_hex.to_ascii_lowercase(),
                        CHECKLIST_UPLOAD_PENDING,
                        crate::numeric::u64_to_i64_saturating(now_ms()),
                    ],
                )
                .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?;
        }
        Ok(())
    }

    /// Destinations that already returned a terminal result (accepted or rejected).
    pub(crate) fn settled_checklist_upload_targets(
        &self,
        checklist_uid: &str,
    ) -> Result<std::collections::HashSet<String>, NodeError> {
        let connection = self.connect()?;
        let mut statement = connection
            .prepare(
                "SELECT destination_hex FROM checklist_upload_targets
                 WHERE checklist_uid = ?1 AND state != ?2",
            )
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?;
        let rows = statement
            .query_map(params![checklist_uid, CHECKLIST_UPLOAD_PENDING], |row| row.get::<_, String>(0))
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?
            .collect::<Result<_, _>>()
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?;
        Ok(rows)
    }

    #[cfg(test)]
    pub(crate) fn checklist_upload_target_state(
        &self,
        checklist_uid: &str,
        destination_hex: &str,
    ) -> Result<Option<String>, NodeError> {
        self.connect()?
            .query_row(
                "SELECT state FROM checklist_upload_targets WHERE checklist_uid = ?1 AND destination_hex = ?2",
                params![checklist_uid, destination_hex.to_ascii_lowercase()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))
    }

    /// Live checklists whose snapshot upload has not been confirmed yet.
    pub(crate) fn upload_pending_checklist_uids(&self) -> Result<Vec<String>, NodeError> {
        let connection = self.connect()?;
        let mut statement = connection
            .prepare("SELECT json FROM checklists ORDER BY uid")
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?;
        let rows: Vec<String> = statement
            .query_map([], |row| row.get(0))
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?
            .collect::<Result<_, _>>()
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?;
        Ok(rows
            .iter()
            .filter_map(|json| serde_json::from_str::<ChecklistRecord>(json).ok())
            .filter(|checklist| {
                checklist.deleted_at.is_none()
                    && matches!(checklist.sync_state, ChecklistSyncState::UploadPending {})
            })
            .map(|checklist| checklist.uid)
            .collect())
    }

    /// Settles one destination of a snapshot upload from its application result. The
    /// checklist becomes Synced once no destination is still pending and at least one
    /// accepted; transport delivery and timeouts leave the destination pending.
    pub(crate) fn record_checklist_delivery(
        &self,
        update: &crate::types::LxmfDeliveryUpdate,
    ) -> Result<Vec<ProjectionInvalidation>, NodeError> {
        let accepted = matches!(update.status, crate::types::LxmfDeliveryStatus::Acknowledged {})
            && matches!(
                update.application_ack_state,
                crate::types::ApplicationAckState::Accepted {}
                    | crate::types::ApplicationAckState::Completed {}
            );
        let rejected = matches!(
            update.application_ack_state,
            crate::types::ApplicationAckState::Rejected {}
        );
        let Some(checklist_uid) = update
            .command_id
            .as_deref()
            .and_then(checklist_uid_from_upload_command_id)
            .filter(|_| {
                (accepted || rejected) && update.command_type.as_deref() == Some("checklist.upload")
            })
        else {
            return Ok(Vec::new());
        };
        let io = |error| crate::error_context::contextual_node_error(NodeError::IoError {}, error);
        let mut connection = self.connect()?;
        let transaction = connection.transaction().map_err(io)?;
        transaction
            .execute(
                "INSERT INTO checklist_upload_targets (checklist_uid, destination_hex, state, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(checklist_uid, destination_hex)
                 DO UPDATE SET state = excluded.state, updated_at_ms = excluded.updated_at_ms",
                params![
                    checklist_uid,
                    update.destination_hex.to_ascii_lowercase(),
                    if accepted { CHECKLIST_UPLOAD_ACCEPTED } else { CHECKLIST_UPLOAD_REJECTED },
                    crate::numeric::u64_to_i64_saturating(now_ms()),
                ],
            )
            .map_err(io)?;
        let (pending, accepted_count): (i64, i64) = transaction
            .query_row(
                "SELECT
                    COALESCE(SUM(state = ?2), 0),
                    COALESCE(SUM(state = ?3), 0)
                 FROM checklist_upload_targets WHERE checklist_uid = ?1",
                params![checklist_uid, CHECKLIST_UPLOAD_PENDING, CHECKLIST_UPLOAD_ACCEPTED],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(io)?;
        let raw: Option<String> = transaction
            .query_row(
                "SELECT json FROM checklists WHERE uid = ?1",
                params![checklist_uid],
                |row| row.get(0),
            )
            .optional()
            .map_err(io)?;
        let Some(mut checklist) = raw.map(|value| deserialize_json::<ChecklistRecord>(&value)).transpose()? else {
            transaction.commit().map_err(io)?;
            return Ok(Vec::new());
        };
        if pending > 0 || accepted_count == 0 || matches!(checklist.sync_state, ChecklistSyncState::Synced {}) {
            transaction.commit().map_err(io)?;
            return Ok(Vec::new());
        }
        checklist.sync_state = ChecklistSyncState::Synced {};
        self.write_checklist_tx(&transaction, &checklist)?;
        let invalidations = self.bump_checklist_projection_revisions_tx(
            &transaction,
            checklist_uid,
            "checklist-upload-acknowledged",
        )?;
        transaction.commit().map_err(io)?;
        Ok(invalidations)
    }
}
