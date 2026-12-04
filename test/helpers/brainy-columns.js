// The columns of each brainy_* table, as created by sql/setup.sql. The fake
// database (helpers/fake-db.js) uses them to reject queries that name a column
// the table doesn't have. test/sql-columns.test.js keeps this list in step with
// setup.sql, so a schema change fails that test until it's updated here too.
module.exports = {
  brainy_todos: [
    'id', 'user_id', 'name', 'summary', 'status', 'priority', 'category', 'created_date', 'due',
    'scheduled_date', 'blocked_by', 'notes', 'created_at', 'updated_at', 'area', 'knowledge_path',
    'recurrence_id', 'event_id',
  ],
  brainy_todo_collateral: [
    'id', 'user_id', 'todo_id', 'filename', 'content_type', 'text_content', 'storage_path', 'created_at',
    'updated_at',
  ],
  brainy_knowledge: ['id', 'user_id', 'path', 'topic', 'summary', 'content', 'created_at', 'updated_at'],
  brainy_knowledge_attachments: ['id', 'user_id', 'knowledge_id', 'path', 'filename', 'storage_path', 'created_at'],
  brainy_archive_entries: [
    'id', 'user_id', 'todo_name', 'completion_date', 'year_month', 'summary_text', 'todo_snapshot',
    'collateral_snapshot', 'created_at', 'recurrence_id', 'outcome', 'event_id',
  ],
  brainy_archive_summaries: ['id', 'user_id', 'year_month', 'content', 'created_at', 'updated_at'],
  brainy_recurrences: [
    'id', 'user_id', 'name', 'summary', 'priority', 'category', 'area', 'knowledge_path', 'notes_template',
    'every_n', 'unit', 'anchor', 'lead_days', 'first_due', 'until', 'status', 'stopped_at', 'created_at',
    'updated_at',
  ],
  brainy_event_kinds: ['kind', 'description'],
  brainy_events: [
    'id', 'user_id', 'kind', 'occurred_on', 'title', 'notes', 'vendor', 'asset', 'knowledge_path',
    'recurrence_id', 'amount', 'reference', 'paid_on', 'paid_amount', 'payment_ref', 'details', 'source',
    'source_ref', 'storage_path', 'created_at', 'updated_at',
  ],
  brainy_captures: ['id', 'user_id', 'text', 'processed_at', 'created_at'],
  brainy_capture_media: ['id', 'user_id', 'capture_id', 'filename', 'content_type', 'storage_path', 'created_at'],
  brainy_scheduled_jobs: [
    'id', 'user_id', 'name', 'description', 'enabled', 'kind', 'command', 'prompt', 'workdir', 'model',
    'permission_mode', 'timeout_minutes', 'trigger', 'cron', 'window_hours', 'max_weekly_pct',
    'max_session_pct', 'runs_per_cycle', 'priority', 'starvation_hours', 'precheck', 'allowed_tools',
    'disallowed_tools', 'run_requested_at', 'last_run_at', 'last_finished_at', 'last_status',
    'last_success_at', 'next_run_at', 'created_at', 'updated_at',
  ],
  brainy_job_runs: [
    'id', 'user_id', 'job_id', 'job_name', 'reason', 'status', 'started_at', 'finished_at', 'exit_code',
    'output_tail', 'host', 'pid', 'usage_before', 'usage_after', 'report', 'transcript_path',
    'permission_denials', 'created_at',
  ],
  brainy_run_events: ['id', 'user_id', 'run_id', 'job_name', 'action', 'target_type', 'target', 'detail', 'created_at'],
  brainy_scheduler_state: [
    'user_id', 'last_tick_at', 'host', 'usage', 'usage_error', 'waiting', 'starved', 'updated_at',
  ],
};
