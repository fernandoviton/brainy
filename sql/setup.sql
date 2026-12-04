-- Brainy Supabase Schema
-- Idempotent: safe to run multiple times

----------------------------------------------------------------------
-- Helper: auto-update updated_at
----------------------------------------------------------------------
create or replace function brainy_update_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

----------------------------------------------------------------------
-- brainy_todos
----------------------------------------------------------------------
create table if not exists brainy_todos (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  name text not null,
  summary text,
  status text not null default 'inbox'
    check (status in ('inbox', 'active', 'later', 'scheduled')),
  priority text default 'P2'
    check (priority in ('P0', 'P1', 'P2', 'P3')),
  category text default 'uncategorized',
  created_date date default current_date,
  due date,
  scheduled_date date,
  blocked_by text[] default '{}',
  notes text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  constraint unique_brainy_todo_name unique (user_id, name),
  constraint brainy_scheduled_needs_date
    check (status != 'scheduled' or scheduled_date is not null)
);

create index if not exists idx_brainy_todos_user_status on brainy_todos (user_id, status);
create index if not exists idx_brainy_todos_user_name on brainy_todos (user_id, name);
create index if not exists idx_brainy_todos_scheduled
  on brainy_todos (scheduled_date) where status = 'scheduled';

drop trigger if exists brainy_todos_updated_at on brainy_todos;
create trigger brainy_todos_updated_at
  before update on brainy_todos
  for each row execute function brainy_update_updated_at();

alter table brainy_todos enable row level security;

drop policy if exists "Users manage own brainy_todos" on brainy_todos;
create policy "Users manage own brainy_todos" on brainy_todos
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_todo_collateral
----------------------------------------------------------------------
create table if not exists brainy_todo_collateral (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  todo_id uuid references brainy_todos(id) on delete cascade not null,
  filename text not null,
  content_type text,
  text_content text,
  storage_path text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  constraint unique_brainy_collateral unique (todo_id, filename),
  constraint brainy_has_content check (text_content is not null or storage_path is not null)
);

drop trigger if exists brainy_todo_collateral_updated_at on brainy_todo_collateral;
create trigger brainy_todo_collateral_updated_at
  before update on brainy_todo_collateral
  for each row execute function brainy_update_updated_at();

alter table brainy_todo_collateral enable row level security;

drop policy if exists "Users manage own brainy_todo_collateral" on brainy_todo_collateral;
create policy "Users manage own brainy_todo_collateral" on brainy_todo_collateral
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_knowledge
----------------------------------------------------------------------
create table if not exists brainy_knowledge (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  path text not null,
  topic text,
  summary text,
  content text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  constraint unique_brainy_knowledge_path unique (user_id, path)
);

create index if not exists idx_brainy_knowledge_user_path
  on brainy_knowledge (user_id, path text_pattern_ops);

drop trigger if exists brainy_knowledge_updated_at on brainy_knowledge;
create trigger brainy_knowledge_updated_at
  before update on brainy_knowledge
  for each row execute function brainy_update_updated_at();

alter table brainy_knowledge enable row level security;

drop policy if exists "Users manage own brainy_knowledge" on brainy_knowledge;
create policy "Users manage own brainy_knowledge" on brainy_knowledge
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_knowledge_attachments
----------------------------------------------------------------------
create table if not exists brainy_knowledge_attachments (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  knowledge_id uuid references brainy_knowledge(id) on delete cascade not null,
  path text not null,
  filename text not null,
  storage_path text not null,
  created_at timestamptz default now()
);

create index if not exists idx_brainy_knowledge_attachments_knowledge
  on brainy_knowledge_attachments (knowledge_id);

alter table brainy_knowledge_attachments enable row level security;

drop policy if exists "Users manage own brainy_knowledge_attachments" on brainy_knowledge_attachments;
create policy "Users manage own brainy_knowledge_attachments" on brainy_knowledge_attachments
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_archive_entries
----------------------------------------------------------------------
create table if not exists brainy_archive_entries (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  todo_name text not null,
  completion_date date,
  year_month text not null,
  summary_text text,
  todo_snapshot jsonb,
  collateral_snapshot jsonb,
  created_at timestamptz default now()
);

create index if not exists idx_brainy_archive_entries_user_month
  on brainy_archive_entries (user_id, year_month);

alter table brainy_archive_entries enable row level security;

drop policy if exists "Users manage own brainy_archive_entries" on brainy_archive_entries;
create policy "Users manage own brainy_archive_entries" on brainy_archive_entries
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_archive_summaries
----------------------------------------------------------------------
create table if not exists brainy_archive_summaries (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  year_month text not null,
  content text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  constraint unique_brainy_archive_summary unique (user_id, year_month)
);

drop trigger if exists brainy_archive_summaries_updated_at on brainy_archive_summaries;
create trigger brainy_archive_summaries_updated_at
  before update on brainy_archive_summaries
  for each row execute function brainy_update_updated_at();

alter table brainy_archive_summaries enable row level security;

drop policy if exists "Users manage own brainy_archive_summaries" on brainy_archive_summaries;
create policy "Users manage own brainy_archive_summaries" on brainy_archive_summaries
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- Recurring TODOs: brainy_recurrences (the rules)
--
-- Every active rule has exactly one open TODO (brainy_todos.recurrence_id),
-- and every rule below is enforced here, so the CLI, the board, agents and
-- the Supabase dashboard all behave the same:
--   * creating a rule creates its first TODO (or adopts an existing one);
--   * the open TODO can't be deleted or detached while its rule is active,
--     except by brainy_complete_todo, which archives it and creates the next;
--   * stopping a rule detaches its open TODO (it becomes a one-off), and a
--     stopped rule stays stopped; rules are never deleted;
--   * template edits are copied onto the open TODO straight away.
-- All functions are security invoker, so RLS applies to everything they do.
----------------------------------------------------------------------
create table if not exists brainy_recurrences (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  name text not null,
  summary text,
  priority text not null default 'P2'
    check (priority in ('P0', 'P1', 'P2', 'P3')),
  category text not null default 'uncategorized',
  area text,
  knowledge_path text,
  notes_template text,
  every_n integer not null check (every_n > 0),
  unit text not null check (unit in ('day', 'week', 'month', 'year')),
  anchor text not null check (anchor in ('completion', 'fixed')),
  lead_days integer not null default 7 check (lead_days >= 0),
  first_due date not null,
  until date,
  status text not null default 'active' check (status in ('active', 'stopped')),
  stopped_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  constraint unique_brainy_recurrence_name unique (user_id, name),
  constraint brainy_recurrence_until_after_first_due check (until is null or until >= first_due),
  constraint brainy_recurrence_stopped_at check ((status = 'stopped') = (stopped_at is not null))
);

drop trigger if exists brainy_recurrences_updated_at on brainy_recurrences;
create trigger brainy_recurrences_updated_at
  before update on brainy_recurrences
  for each row execute function brainy_update_updated_at();

alter table brainy_recurrences enable row level security;

drop policy if exists "Users manage own brainy_recurrences" on brainy_recurrences;
create policy "Users manage own brainy_recurrences" on brainy_recurrences
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Occurrence fields on TODOs, and rule history on the archive.
alter table brainy_todos add column if not exists area text;
alter table brainy_todos add column if not exists knowledge_path text;
alter table brainy_todos add column if not exists recurrence_id uuid references brainy_recurrences(id);
alter table brainy_archive_entries add column if not exists recurrence_id uuid references brainy_recurrences(id);
alter table brainy_archive_entries add column if not exists outcome text not null default 'done'
  check (outcome in ('done', 'skipped'));

-- Only open TODOs live in brainy_todos, so this is "one open TODO per rule".
create unique index if not exists idx_brainy_todos_one_open_per_rule
  on brainy_todos (recurrence_id) where recurrence_id is not null;
create index if not exists idx_brainy_archive_entries_recurrence
  on brainy_archive_entries (recurrence_id, completion_date desc) where recurrence_id is not null;

-- auth.uid(), or an error: the functions below act for a signed-in user only.
create or replace function brainy_require_user()
returns uuid
language plpgsql stable security invoker set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Brainy functions must be called by a signed-in user (auth.uid() is null)';
  end if;
  return uid;
end;
$$;

-- p_start + p_k * (p_every_n p_unit). Fixed series are always computed from
-- first_due this way, so month ends never drift (Jan 31 -> Feb 28 -> Mar 31).
create or replace function brainy_recurrence_step(p_start date, p_every_n integer, p_unit text, p_k integer)
returns date
language sql immutable security invoker set search_path = public
as $$
  select (p_start + case p_unit
    when 'day' then make_interval(days => p_every_n * p_k)
    when 'week' then make_interval(weeks => p_every_n * p_k)
    when 'month' then make_interval(months => p_every_n * p_k)
    when 'year' then make_interval(years => p_every_n * p_k)
  end)::date
$$;

-- The first date of the series first_due + k * every_n unit (k >= 0) that is
-- after p_after.
create or replace function brainy_next_fixed_due(p_first_due date, p_every_n integer, p_unit text, p_after date)
returns date
language plpgsql immutable security invoker set search_path = public
as $$
declare
  span interval;
  k integer;
begin
  if p_after is null or p_after < p_first_due then
    return p_first_due;
  end if;
  span := age(p_after, p_first_due);
  -- Start just below the answer, then walk forward.
  k := case p_unit
    when 'day' then (p_after - p_first_due) / p_every_n
    when 'week' then (p_after - p_first_due) / (7 * p_every_n)
    when 'month' then ((extract(year from span) * 12 + extract(month from span)) / p_every_n)::integer
    when 'year' then (extract(year from span) / p_every_n)::integer
  end;
  k := greatest(k - 1, 0);
  while brainy_recurrence_step(p_first_due, p_every_n, p_unit, k) <= p_after loop
    k := k + 1;
  end loop;
  return brainy_recurrence_step(p_first_due, p_every_n, p_unit, k);
end;
$$;

-- When the occurrence after one finished on p_completed_on is due.
--   completion: p_completed_on + every_n unit.
--   fixed:      the first slot after the finished occurrence's due date, the
--               completion date and today, so finishing early doesn't recreate
--               the same slot and finishing late doesn't create a backlog.
create or replace function brainy_recurrence_next_due(
  p_rule brainy_recurrences, p_last_due date, p_completed_on date, p_today date
)
returns date
language sql immutable security invoker set search_path = public
as $$
  select case p_rule.anchor
    when 'completion' then brainy_recurrence_step(p_completed_on, p_rule.every_n, p_rule.unit, 1)
    else brainy_next_fixed_due(p_rule.first_due, p_rule.every_n, p_rule.unit,
                               greatest(p_last_due, p_completed_on, p_today))
  end
$$;

-- Set a TODO's due date and derive its status: scheduled lead_days before the
-- due date while that's still in the future, otherwise active. (A TODO has a
-- scheduled_date if and only if it is scheduled.)
create or replace function brainy_set_occurrence_due(p_todo_id uuid, p_due date, p_lead_days integer)
returns void
language sql security invoker set search_path = public
as $$
  update brainy_todos set
    due = p_due,
    status = case when p_due - p_lead_days > current_date then 'scheduled' else 'active' end,
    scheduled_date = case when p_due - p_lead_days > current_date then p_due - p_lead_days end
  where id = p_todo_id
$$;

-- Insert a rule's next open TODO, due on p_due. Collateral is never copied.
create or replace function brainy_insert_occurrence(p_rule brainy_recurrences, p_due date)
returns brainy_todos
language plpgsql security invoker set search_path = public
as $$
declare
  t brainy_todos;
  shows_on date := p_due - p_rule.lead_days;
  constraint_hit text;
begin
  insert into brainy_todos (
    user_id, name, summary, status, priority, category, area, knowledge_path, notes,
    due, scheduled_date, recurrence_id
  ) values (
    p_rule.user_id, p_rule.name, p_rule.summary,
    case when shows_on > current_date then 'scheduled' else 'active' end,
    p_rule.priority, p_rule.category, p_rule.area, p_rule.knowledge_path, p_rule.notes_template,
    p_due, case when shows_on > current_date then shows_on end, p_rule.id
  )
  returning * into t;
  return t;
exception when unique_violation then
  get stacked diagnostics constraint_hit = constraint_name;
  if constraint_hit = 'unique_brainy_todo_name' then
    raise exception 'Cannot create the TODO for rule "%": a TODO with that name already exists (duplicate name)', p_rule.name
      using errcode = 'unique_violation',
            hint = 'To turn that TODO into the rule''s open TODO, create the rule with adopt (recurrence create --adopt).';
  end if;
  raise;
end;
$$;

-- Rules: a stopped rule stays stopped, stopped_at follows status.
create or replace function brainy_recurrences_before_write()
returns trigger
language plpgsql security invoker set search_path = public
as $$
begin
  if tg_op = 'INSERT' and new.status <> 'active' then
    raise exception 'A new rule must be active';
  end if;
  if tg_op = 'UPDATE' and old.status = 'stopped' and new.status = 'active' then
    raise exception 'Rule "%" is stopped, and a stopped rule stays stopped. Create a new rule instead.', old.name
      using errcode = 'BRR03';
  end if;
  if new.status = 'stopped' and new.stopped_at is null then
    new.stopped_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists brainy_recurrences_before_write on brainy_recurrences;
create trigger brainy_recurrences_before_write
  before insert or update on brainy_recurrences
  for each row execute function brainy_recurrences_before_write();

-- A new rule gets its first TODO, due on first_due. Inside
-- brainy_create_recurrence(p_adopt => true) it adopts the existing,
-- unattached TODO of the same name instead (keeping its notes and history).
create or replace function brainy_recurrences_after_insert()
returns trigger
language plpgsql security invoker set search_path = public
as $$
declare
  adopt_id uuid;
begin
  if coalesce(current_setting('brainy.adopt_existing', true), '') = 'on' then
    select id into adopt_id from brainy_todos
      where user_id = new.user_id and name = new.name and recurrence_id is null
      for update;
    if adopt_id is null then
      raise exception 'There is no TODO named "%" without a rule to adopt', new.name;
    end if;
    update brainy_todos set
      recurrence_id = new.id,
      summary = coalesce(new.summary, summary),
      priority = new.priority,
      category = new.category,
      area = new.area,
      knowledge_path = new.knowledge_path
    where id = adopt_id;
    perform brainy_set_occurrence_due(adopt_id, new.first_due, new.lead_days);
  else
    perform brainy_insert_occurrence(new, new.first_due);
  end if;
  return null;
end;
$$;

drop trigger if exists brainy_recurrences_after_insert on brainy_recurrences;
create trigger brainy_recurrences_after_insert
  after insert on brainy_recurrences
  for each row execute function brainy_recurrences_after_insert();

-- Stopping detaches the open TODO; template edits are copied onto it (only
-- the fields that changed, so the TODO's own edits to the others survive).
-- Schedule edits wait for the next completion (or brainy_update_recurrence's
-- p_recompute_open).
create or replace function brainy_recurrences_after_update()
returns trigger
language plpgsql security invoker set search_path = public
as $$
begin
  if old.status = 'active' and new.status = 'stopped' then
    update brainy_todos set recurrence_id = null where recurrence_id = new.id;
    return null;
  end if;
  if new.status = 'active'
     and (new.summary, new.priority, new.category, new.area, new.knowledge_path)
         is distinct from (old.summary, old.priority, old.category, old.area, old.knowledge_path) then
    update brainy_todos t set
      summary = case when new.summary is distinct from old.summary then new.summary else t.summary end,
      priority = case when new.priority is distinct from old.priority then new.priority else t.priority end,
      category = case when new.category is distinct from old.category then new.category else t.category end,
      area = case when new.area is distinct from old.area then new.area else t.area end,
      knowledge_path = case when new.knowledge_path is distinct from old.knowledge_path
                            then new.knowledge_path else t.knowledge_path end
    where t.recurrence_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists brainy_recurrences_after_update on brainy_recurrences;
create trigger brainy_recurrences_after_update
  after update on brainy_recurrences
  for each row execute function brainy_recurrences_after_update();

create or replace function brainy_recurrences_no_delete()
returns trigger
language plpgsql security invoker set search_path = public
as $$
begin
  raise exception 'Recurrence rules cannot be deleted (rule "%")', old.name
    using errcode = 'BRR02',
          hint = 'Stop it instead: recurrence stop ' || old.name;
end;
$$;

drop trigger if exists brainy_recurrences_no_delete on brainy_recurrences;
create trigger brainy_recurrences_no_delete
  before delete on brainy_recurrences
  for each row execute function brainy_recurrences_no_delete();

-- The open TODO of an active rule can't be deleted, detached or re-pointed.
-- brainy_complete_todo lets its own delete through by naming the TODO in the
-- transaction-local setting brainy.completing_todo. A TODO can only be
-- attached to an active rule of its own user.
create or replace function brainy_todos_guard_recurrence()
returns trigger
language plpgsql security invoker set search_path = public
as $$
declare
  old_rule brainy_recurrences;
begin
  if tg_op in ('UPDATE', 'DELETE') and old.recurrence_id is not null
     and (tg_op = 'DELETE' or new.recurrence_id is distinct from old.recurrence_id) then
    select * into old_rule from brainy_recurrences where id = old.recurrence_id;
    if old_rule.status = 'active'
       and (tg_op = 'UPDATE'
            or coalesce(current_setting('brainy.completing_todo', true), '') <> old.id::text) then
      raise exception 'TODO "%" repeats (rule "%"), so it cannot be %',
        old.name, old_rule.name,
        case tg_op when 'DELETE' then 'deleted' else 'detached from its rule' end
        using errcode = 'BRR01',
              hint = 'Finish it with "todo complete ' || old.name || '" or "todo skip ' || old.name ||
                     '", or end the rule with "recurrence stop ' || old_rule.name || '".';
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.recurrence_id is not null
     and (tg_op = 'INSERT' or new.recurrence_id is distinct from old.recurrence_id) then
    if not exists (
      select 1 from brainy_recurrences
      where id = new.recurrence_id and user_id = new.user_id and status = 'active'
    ) then
      raise exception 'TODO "%" can only be attached to an active rule of yours', new.name;
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists brainy_todos_guard_recurrence on brainy_todos;
create trigger brainy_todos_guard_recurrence
  before insert or delete or update of recurrence_id on brainy_todos
  for each row execute function brainy_todos_guard_recurrence();

-- Create a rule (and, by the insert trigger, its first TODO). p_adopt attaches
-- the existing TODO named p_name instead of creating one.
create or replace function brainy_create_recurrence(
  p_name text,
  p_summary text,
  p_every_n integer,
  p_unit text,
  p_anchor text,
  p_first_due date,
  p_lead_days integer default 7,
  p_until date default null,
  p_priority text default 'P2',
  p_category text default 'uncategorized',
  p_area text default null,
  p_knowledge_path text default null,
  p_notes_template text default null,
  p_adopt boolean default false
)
returns brainy_recurrences
language plpgsql security invoker set search_path = public
as $$
declare
  uid uuid := brainy_require_user();
  r brainy_recurrences;
begin
  perform set_config('brainy.adopt_existing', case when p_adopt then 'on' else '' end, true);
  insert into brainy_recurrences (
    user_id, name, summary, every_n, unit, anchor, first_due, lead_days, until,
    priority, category, area, knowledge_path, notes_template
  ) values (
    uid, p_name, p_summary, p_every_n, p_unit, p_anchor, p_first_due, coalesce(p_lead_days, 7), p_until,
    coalesce(p_priority, 'P2'), coalesce(p_category, 'uncategorized'), p_area, p_knowledge_path, p_notes_template
  )
  returning * into r;
  perform set_config('brainy.adopt_existing', '', true);
  return r;
end;
$$;

-- Re-derive the open TODO's due date (and so its status) from the rule as it
-- is now, as if its last completion had just happened under this schedule.
create or replace function brainy_recompute_open(p_rule brainy_recurrences)
returns void
language plpgsql security invoker set search_path = public
as $$
declare
  last brainy_archive_entries;
  next_due date;
begin
  select * into last from brainy_archive_entries
    where recurrence_id = p_rule.id
    order by completion_date desc, created_at desc
    limit 1;
  if last.id is null then
    next_due := p_rule.first_due;
  else
    next_due := brainy_recurrence_next_due(p_rule, (last.todo_snapshot ->> 'due')::date,
                                           last.completion_date, last.created_at::date);
  end if;
  perform brainy_set_occurrence_due(t.id, next_due, p_rule.lead_days)
    from brainy_todos t where t.recurrence_id = p_rule.id;
end;
$$;

-- Change a rule. p_changes is a JSON object of the fields to set (null clears
-- a nullable one). Template fields reach the open TODO at once (trigger);
-- schedule fields from the next completion, or now with p_recompute_open.
create or replace function brainy_update_recurrence(
  p_name text,
  p_changes jsonb default '{}',
  p_recompute_open boolean default false
)
returns brainy_recurrences
language plpgsql security invoker set search_path = public
as $$
declare
  uid uuid := brainy_require_user();
  allowed text[] := array['summary', 'priority', 'category', 'area', 'knowledge_path', 'notes_template',
                          'every_n', 'unit', 'anchor', 'lead_days', 'first_due', 'until'];
  c jsonb := coalesce(p_changes, '{}');
  k text;
  r brainy_recurrences;
begin
  if jsonb_typeof(c) <> 'object' then
    raise exception 'p_changes must be a JSON object';
  end if;
  for k in select jsonb_object_keys(c) loop
    if not (k = any(allowed)) then
      raise exception 'Cannot change "%" on a rule (allowed: %)', k, array_to_string(allowed, ', ')
        using hint = case k
          when 'status' then 'Stop a rule with: recurrence stop ' || p_name
          else 'Check the field name.' end;
    end if;
  end loop;
  select * into r from brainy_recurrences where user_id = uid and name = p_name for update;
  if not found then
    raise exception 'Recurrence rule "%" not found', p_name using errcode = 'P0002';
  end if;
  update brainy_recurrences set
    summary = case when c ? 'summary' then c ->> 'summary' else summary end,
    priority = case when c ? 'priority' then c ->> 'priority' else priority end,
    category = case when c ? 'category' then c ->> 'category' else category end,
    area = case when c ? 'area' then c ->> 'area' else area end,
    knowledge_path = case when c ? 'knowledge_path' then c ->> 'knowledge_path' else knowledge_path end,
    notes_template = case when c ? 'notes_template' then c ->> 'notes_template' else notes_template end,
    every_n = case when c ? 'every_n' then (c ->> 'every_n')::integer else every_n end,
    unit = case when c ? 'unit' then c ->> 'unit' else unit end,
    anchor = case when c ? 'anchor' then c ->> 'anchor' else anchor end,
    lead_days = case when c ? 'lead_days' then (c ->> 'lead_days')::integer else lead_days end,
    first_due = case when c ? 'first_due' then (c ->> 'first_due')::date else first_due end,
    until = case when c ? 'until' then (c ->> 'until')::date else until end
  where id = r.id
  returning * into r;
  if p_recompute_open and r.status = 'active' then
    perform brainy_recompute_open(r);
  end if;
  return r;
end;
$$;

----------------------------------------------------------------------
-- Events: brainy_event_kinds (the vocabulary) and brainy_events
--
-- An event is a completed thing worth looking up later (a contractor job, a
-- purchase, an account change, ...). Only things that happened: anything still
-- pending is a TODO. Vendor and asset are plain names (the ones their
-- knowledge entries use), not links. Rules, enforced here:
--   * the kind is one of brainy_event_kinds (BRE01);
--   * a job names its vendor, a purchase its vendor and amount (BRE02/03);
--   * nothing is dated in the future (BRE04), or paid before it happened (BRE11);
--   * once recorded, only the payment fields and storage_path change (BRE05):
--     a wrong event is deleted and recorded again;
--   * a title (BRE08) and a date (BRE09); amounts with at most 2 decimals,
--     under 10 billion (BRE10); storage_path in the user's folder (BRE12);
--   * source 'todo' only from brainy_complete_todo (BRE13);
--   * an event's source + source_ref + kind is recorded once per user;
--   * TODOs and archive rows link only to their user's own events, and an
--     event only to its user's own rule (BRE07).
-- See sql/SCHEMA.md (Events) and docs/structured-storage-design.md.
----------------------------------------------------------------------

-- Global, not per user: adding a kind is a row here (signed-in users only
-- read it). on conflict updates descriptions and never deletes a kind.
create table if not exists brainy_event_kinds (
  kind text primary key check (kind ~ '^[a-z][a-z_]*$'),
  description text not null
);

insert into brainy_event_kinds (kind, description) values
  ('job', 'A vendor or contractor did work'),
  ('purchase', 'Bought something notable'),
  ('maintenance', 'Upkeep done yourself'),
  ('appointment', 'Attended something scheduled'),
  ('account_change', 'Changed a service, account or plan'),
  ('booking', 'Reserved travel or lodging'),
  ('research', 'Figured something out (findings live in knowledge)'),
  ('communication', 'A contact worth remembering')
on conflict (kind) do update set description = excluded.description;

alter table brainy_event_kinds enable row level security;

drop policy if exists "Signed-in users read brainy_event_kinds" on brainy_event_kinds;
create policy "Signed-in users read brainy_event_kinds" on brainy_event_kinds
  for select to authenticated using (true);

revoke insert, update, delete, truncate, references, trigger on table brainy_event_kinds from authenticated;

create table if not exists brainy_events (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  kind text not null references brainy_event_kinds(kind),
  occurred_on date not null,
  title text not null check (btrim(title) <> ''),
  notes text,
  vendor text,
  asset text,
  knowledge_path text,
  recurrence_id uuid references brainy_recurrences(id),
  amount numeric,
  reference text,
  paid_on date,
  paid_amount numeric,
  payment_ref text,
  details jsonb check (details is null or jsonb_typeof(details) = 'object'),
  source text not null default 'manual',
  source_ref text,
  storage_path text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  constraint brainy_event_paid_needs_paid_on
    check (paid_on is not null or (paid_amount is null and payment_ref is null))
);

-- Amounts are plain numeric so the trigger sees what was given (numeric(12,2)
-- would round 12.345 silently before it). Widening is a no-op once done.
alter table brainy_events alter column amount type numeric;
alter table brainy_events alter column paid_amount type numeric;

-- Where it came from: todo (brainy_complete_todo, source_ref = the archive
-- row), email (the Gmail message ID), capture (the capture id), manual, import.
alter table brainy_events drop constraint if exists brainy_events_source_check;
alter table brainy_events add constraint brainy_events_source_check
  check (source in ('todo', 'email', 'capture', 'manual', 'import'));

-- Nothing is recorded twice from the same source (an email, an archive row).
-- Per kind, so one invoice email can carry a job and a purchase.
create unique index if not exists idx_brainy_events_source
  on brainy_events (user_id, source, source_ref, kind) where source_ref is not null;
create index if not exists idx_brainy_events_user_occurred
  on brainy_events (user_id, occurred_on desc);
create index if not exists idx_brainy_events_user_kind
  on brainy_events (user_id, kind, occurred_on desc);
-- No index on vendor/asset: lookups are substring ilike over a few hundred
-- rows, which a btree can't serve (pg_trgm if it's ever needed).

drop trigger if exists brainy_events_updated_at on brainy_events;
create trigger brainy_events_updated_at
  before update on brainy_events
  for each row execute function brainy_update_updated_at();

alter table brainy_events enable row level security;

drop policy if exists "Users manage own brainy_events" on brainy_events;
create policy "Users manage own brainy_events" on brainy_events
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- The completion an event came from, and the event a TODO follows up on (the
-- pay-the-invoice TODO -> the job). Deleting the event only unlinks them.
alter table brainy_archive_entries add column if not exists event_id uuid references brainy_events(id) on delete set null;
alter table brainy_todos add column if not exists event_id uuid references brainy_events(id) on delete set null;
create index if not exists idx_brainy_archive_entries_event
  on brainy_archive_entries (event_id) where event_id is not null;
create index if not exists idx_brainy_todos_event
  on brainy_todos (event_id) where event_id is not null;

-- The latest calendar date anywhere on Earth (UTC+14), so a real "today" is
-- never refused whatever the server's or the client's timezone. The CLI checks
-- the exact local date itself.
create or replace function brainy_latest_today()
returns date
language sql stable security invoker set search_path = public
as $$
  select ((now() at time zone 'UTC') + interval '14 hours')::date
$$;

-- Normalise names, then check every event rule (named triggers fire in
-- alphabetical order, so this runs before brainy_events_updated_at).
create or replace function brainy_events_before_write()
returns trigger
language plpgsql security invoker set search_path = public
as $$
declare
  latest date := brainy_latest_today();
  editable text[] := array['paid_on', 'paid_amount', 'payment_ref', 'storage_path', 'updated_at'];
  col text;
  val numeric;
begin
  new.title := nullif(btrim(new.title), '');
  new.vendor := nullif(btrim(new.vendor), '');
  new.asset := nullif(btrim(new.asset), '');
  new.reference := nullif(btrim(new.reference), '');
  new.knowledge_path := nullif(btrim(new.knowledge_path), '');
  new.storage_path := nullif(btrim(new.storage_path), '');

  if tg_op = 'UPDATE' and (to_jsonb(new) - editable) is distinct from (to_jsonb(old) - editable) then
    raise exception 'Event "%" can''t be changed once recorded (only paid_on, paid_amount, payment_ref and storage_path can)', old.title
      using errcode = 'BRE05',
            hint = 'Only payment fields and the attached file change after recording; delete the event and record it again: event delete ' ||
                   left(old.id::text, 8) || ', then event record.';
  end if;

  if new.title is null then
    raise exception 'An event needs a title'
      using errcode = 'BRE08', hint = 'Say what happened, written for the history ("Replaced crawlspace condensate pump").';
  end if;
  if new.occurred_on is null then
    raise exception 'An event needs a date (occurred_on)'
      using errcode = 'BRE09', hint = 'The date it happened, YYYY-MM-DD.';
  end if;
  if not exists (select 1 from brainy_event_kinds where kind = new.kind) then
    raise exception 'Unknown event kind "%"', coalesce(new.kind, 'null')
      using errcode = 'BRE01',
            hint = 'Kinds: ' || (select string_agg(kind, ', ' order by kind) from brainy_event_kinds) ||
                   '. If none fits, the thing is probably not worth recording as an event.';
  end if;
  if new.kind in ('job', 'purchase') and new.vendor is null then
    raise exception 'A % event needs a vendor', new.kind
      using errcode = 'BRE02',
            hint = 'Use the vendor''s name as its knowledge entry spells it (knowledge search "<name>").';
  end if;
  if new.kind = 'purchase' and new.amount is null then
    raise exception 'A purchase event needs an amount'
      using errcode = 'BRE03', hint = 'Pass the amount paid (negative for a refund or credit).';
  end if;
  foreach col in array array['amount', 'paid_amount'] loop
    val := case col when 'amount' then new.amount else new.paid_amount end;
    if val is not null and (val <> round(val, 2) or abs(val) >= 10000000000) then
      raise exception 'Event % % must have at most 2 decimals and be under 10 billion', col, val
        using errcode = 'BRE10', hint = 'Dollars and cents (at most 2 decimals), e.g. 412.00; negative for a credit.';
    end if;
  end loop;
  if tg_op = 'INSERT' and new.occurred_on > latest then
    raise exception 'Event date % is in the future', new.occurred_on
      using errcode = 'BRE04',
            hint = 'Events record things that already happened; something still to do is a TODO.';
  end if;
  if new.paid_on > latest and (tg_op = 'INSERT' or new.paid_on is distinct from old.paid_on) then
    raise exception 'Payment date % is in the future', new.paid_on
      using errcode = 'BRE04',
            hint = 'Record the payment once it is made; until then, paying it is a TODO.';
  end if;
  if new.paid_on < new.occurred_on and (tg_op = 'INSERT' or new.paid_on is distinct from old.paid_on) then
    raise exception 'Payment date % is before the event (%)', new.paid_on, new.occurred_on
      using errcode = 'BRE11', hint = 'Check both dates: an event is paid on or after the day it happened.';
  end if;
  if new.storage_path is not null and left(new.storage_path, 37) <> new.user_id::text || '/'
     and (tg_op = 'INSERT' or new.storage_path is distinct from old.storage_path) then
    raise exception 'storage_path "%" is not in your folder of brainy_files', new.storage_path
      using errcode = 'BRE12', hint = 'A file in brainy_files under ' || new.user_id::text || '/.';
  end if;
  if tg_op = 'INSERT' and new.source = 'todo'
     and coalesce(current_setting('brainy.recording_completion_event', true), '') <> 'on' then
    raise exception 'Source "todo" is only for an event recorded while completing a TODO'
      using errcode = 'BRE13',
            hint = 'Use todo complete <name> --event-kind ... to record it with the completion, or another source.';
  end if;
  if tg_op = 'INSERT' and new.recurrence_id is not null
     and not exists (select 1 from brainy_recurrences where id = new.recurrence_id and user_id = new.user_id) then
    raise exception 'Recurrence % not found', new.recurrence_id
      using errcode = 'BRE07', hint = 'An event can only name one of your own rules (recurrence list).';
  end if;
  return new;
end;
$$;

drop trigger if exists brainy_events_before_write on brainy_events;
create trigger brainy_events_before_write
  before insert or update on brainy_events
  for each row execute function brainy_events_before_write();

-- A TODO or archive row links only to an event of its own user.
create or replace function brainy_guard_event_link()
returns trigger
language plpgsql security invoker set search_path = public
as $$
begin
  if new.event_id is not null
     and (tg_op = 'INSERT' or new.event_id is distinct from old.event_id)
     and not exists (select 1 from brainy_events where id = new.event_id and user_id = new.user_id) then
    raise exception 'Event % not found', new.event_id
      using errcode = 'BRE07', hint = 'Link to one of your own events (event list).';
  end if;
  return new;
end;
$$;

drop trigger if exists brainy_todos_guard_event_link on brainy_todos;
create trigger brainy_todos_guard_event_link
  before insert or update of event_id on brainy_todos
  for each row execute function brainy_guard_event_link();

drop trigger if exists brainy_archive_entries_guard_event_link on brainy_archive_entries;
create trigger brainy_archive_entries_guard_event_link
  before insert or update of event_id on brainy_archive_entries
  for each row execute function brainy_guard_event_link();

revoke all on function brainy_latest_today() from public, anon;
revoke all on function brainy_events_before_write() from public, anon;
revoke all on function brainy_guard_event_link() from public, anon;

grant execute on function brainy_latest_today() to authenticated;
grant execute on function brainy_events_before_write() to authenticated;
grant execute on function brainy_guard_event_link() to authenticated;

----------------------------------------------------------------------
-- Recurring TODOs (continued): completing a TODO (which can record an
-- event, so it comes after brainy_events) and projecting due dates.
----------------------------------------------------------------------
-- Finish a TODO: the single archive path, one-off or recurring. In one
-- transaction: optionally record an event (p_event, see below), snapshot the
-- TODO and its collateral into the archive, append the month's summary, delete
-- the TODO, and, if it has an active rule, create the next occurrence (or stop
-- the rule once the next due date passes until).
--
-- p_event: a JSON object of event fields (kind, title, occurred_on, notes,
-- vendor, asset, knowledge_path, amount, reference, paid_on, paid_amount,
-- payment_ref, details, storage_path). occurred_on defaults to p_completed_on;
-- source is 'todo', source_ref the archive row's id, and recurrence_id the
-- TODO's rule. The archive row links to it. Null (the default) records none.
--
-- The 4-argument version came before events. create or replace with a new
-- argument list would add an overload (and make named calls ambiguous), so
-- drop it by its exact signature: a no-op once it's gone.
drop function if exists brainy_complete_todo(text, date, text, text);
create or replace function brainy_complete_todo(
  p_name text,
  p_completed_on date default current_date,
  p_summary text default null,
  p_outcome text default 'done',
  p_event jsonb default null
)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  uid uuid := brainy_require_user();
  event_keys text[] := array['kind', 'title', 'occurred_on', 'notes', 'vendor', 'asset', 'knowledge_path',
                             'amount', 'reference', 'paid_on', 'paid_amount', 'payment_ref', 'details',
                             'storage_path'];
  t brainy_todos;
  r brainy_recurrences;
  nxt brainy_todos;
  e brainy_events;
  k text;
  arch_id uuid := gen_random_uuid();
  ev_id uuid;
  ym text;
  summary_text text;
  section text;
  collateral jsonb;
  next_due date;
  stopped boolean := false;
begin
  if p_outcome is null or p_outcome not in ('done', 'skipped') then
    raise exception 'outcome must be done or skipped (got %)', coalesce(p_outcome, 'null');
  end if;
  if p_event is not null then
    if jsonb_typeof(p_event) <> 'object' then
      raise exception 'p_event must be a JSON object';
    end if;
    if p_outcome <> 'done' then
      raise exception 'A skipped occurrence didn''t happen, so it records no event'
        using errcode = 'BRE06', hint = 'Complete it instead of skipping it, or skip it without an event.';
    end if;
    for k in select jsonb_object_keys(p_event) loop
      if not (k = any(event_keys)) then
        raise exception 'Cannot set "%" on an event recorded by a completion (allowed: %)', k, array_to_string(event_keys, ', ')
          using hint = case when k in ('source', 'source_ref', 'recurrence_id', 'user_id', 'id')
            then 'It is set from the TODO and its archive row.' else 'Check the field name.' end;
      end if;
    end loop;
  end if;
  p_completed_on := coalesce(p_completed_on, current_date);
  select * into t from brainy_todos where user_id = uid and name = p_name for update;
  if not found then
    raise exception 'TODO "%" not found', p_name using errcode = 'P0002';
  end if;

  -- 0. The event, first, so the archive row can link to it. Its rules (the
  -- trigger) roll the whole completion back.
  if p_event is not null then
    begin
      e := jsonb_populate_record(null::brainy_events, p_event);
    exception when data_exception then
      raise exception 'Bad event field: %', sqlerrm
        using errcode = 'BRE09',
              hint = 'Dates are YYYY-MM-DD (occurred_on, paid_on) and amounts numbers (amount, paid_amount).';
    end;
    perform set_config('brainy.recording_completion_event', 'on', true);
    insert into brainy_events (
      user_id, kind, occurred_on, title, notes, vendor, asset, knowledge_path, recurrence_id,
      amount, reference, paid_on, paid_amount, payment_ref, details, source, source_ref, storage_path
    ) values (
      uid, e.kind, coalesce(e.occurred_on, p_completed_on), e.title, e.notes, e.vendor, e.asset, e.knowledge_path,
      t.recurrence_id, e.amount, e.reference, e.paid_on, e.paid_amount, e.payment_ref, e.details,
      'todo', arch_id::text, e.storage_path
    )
    returning id into ev_id;
    perform set_config('brainy.recording_completion_event', '', true);
  end if;

  summary_text := coalesce(nullif(btrim(p_summary), ''),
                           case p_outcome when 'done' then 'Completed.' else 'Skipped.' end);
  ym := to_char(p_completed_on, 'YYYY_MM');

  -- 1. Snapshot. Binary collateral keeps its storage_path (the file stays in
  -- storage); text collateral keeps its content, which the cascade would lose.
  select jsonb_agg(jsonb_build_object(
           'filename', filename, 'content_type', content_type,
           'storage_path', storage_path, 'text_content', text_content) order by filename)
    into collateral
    from brainy_todo_collateral where todo_id = t.id;
  insert into brainy_archive_entries (
    id, user_id, todo_name, completion_date, year_month, summary_text,
    todo_snapshot, collateral_snapshot, recurrence_id, outcome, event_id
  ) values (
    arch_id, uid, t.name, p_completed_on, ym, summary_text,
    to_jsonb(t) - 'id' - 'user_id', collateral, t.recurrence_id, p_outcome, ev_id
  );

  -- 2. The month's summary.
  section := E'\n\n## ' || t.name || ' (' ||
             case p_outcome when 'done' then 'completed' else 'skipped' end || ' ' ||
             to_char(p_completed_on, 'YYYY-MM-DD') || E')\n\n' || summary_text || E'\n';
  insert into brainy_archive_summaries (user_id, year_month, content)
    values (uid, ym, '# Archive — ' || replace(ym, '_', '-') || section)
    on conflict (user_id, year_month) do update
      set content = regexp_replace(coalesce(brainy_archive_summaries.content, ''), '\s+$', '') || section;

  -- 3. Delete it (collateral cascades), past the recurring-TODO guard.
  perform set_config('brainy.completing_todo', t.id::text, true);
  delete from brainy_todos where id = t.id;
  perform set_config('brainy.completing_todo', '', true);

  -- 4. The next occurrence.
  if t.recurrence_id is not null then
    select * into r from brainy_recurrences where id = t.recurrence_id for update;
    if r.status = 'active' then
      next_due := brainy_recurrence_next_due(r, t.due, p_completed_on, current_date);
      if r.until is not null and next_due > r.until then
        update brainy_recurrences set status = 'stopped' where id = r.id;
        stopped := true;
      else
        nxt := brainy_insert_occurrence(r, next_due);
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'name', t.name,
    'archived', true,
    'year_month', ym,
    'outcome', p_outcome,
    'recurrence_id', t.recurrence_id,
    'rule_stopped', stopped,
    'event_id', ev_id,
    'next', case when nxt.id is null then null else jsonb_build_object(
      'name', nxt.name, 'due', nxt.due, 'status', nxt.status, 'scheduled_date', nxt.scheduled_date) end
  );
end;
$$;

-- Future due dates of an active rule after its open TODO (due p_open_due), up
-- to p_to, until and p_cap dates. Counted from the open TODO's due date, or
-- today if it's overdue, so for anchor = completion they're estimates.
create or replace function brainy_project_dues(p_rule brainy_recurrences, p_open_due date, p_to date, p_cap integer)
returns setof date
language plpgsql stable security invoker set search_path = public
as $$
declare
  base date := greatest(p_open_due, current_date);
  d date := base;
  i integer := 0;
begin
  while i < p_cap loop
    i := i + 1;
    if p_rule.anchor = 'completion' then
      d := brainy_recurrence_step(base, p_rule.every_n, p_rule.unit, i);
    else
      d := brainy_next_fixed_due(p_rule.first_due, p_rule.every_n, p_rule.unit, d);
    end if;
    exit when d > p_to or (p_rule.until is not null and d > p_rule.until);
    return next d;
  end loop;
end;
$$;

-- What's coming up: open TODOs due between p_from (null = no lower bound) and
-- p_to, plus projected occurrences of active rules (projected = true, status
-- null), optionally for one rule or category.
create or replace function brainy_upcoming(
  p_from date,
  p_to date,
  p_recurrence_id uuid default null,
  p_category text default null
)
returns table (
  name text, summary text, due date, status text, priority text, category text,
  area text, recurrence_id uuid, projected boolean, overdue boolean
)
language plpgsql stable security invoker set search_path = public
as $$
#variable_conflict use_column
declare
  uid uuid := brainy_require_user();
begin
  if p_to is null then
    raise exception 'p_to is required';
  end if;
  return query
  select u.name, u.summary, u.due, u.status, u.priority, u.category, u.area, u.recurrence_id,
         u.projected, (not u.projected and u.due < current_date) as overdue
  from (
    select t.name, t.summary, t.due, t.status, t.priority, t.category, t.area, t.recurrence_id,
           false as projected
    from brainy_todos t
    where t.user_id = uid and t.due is not null
      and t.due <= p_to and (p_from is null or t.due >= p_from)
      and (p_recurrence_id is null or t.recurrence_id = p_recurrence_id)
      and (p_category is null or t.category = p_category)
    union all
    select r.name, r.summary, p.due, null::text, r.priority, r.category, r.area, r.id, true
    from brainy_recurrences r
    join brainy_todos t on t.recurrence_id = r.id and t.due is not null
    cross join lateral brainy_project_dues(r, t.due, p_to, 100) as p(due)
    where r.user_id = uid and r.status = 'active'
      and (p_from is null or p.due >= p_from)
      and (p_recurrence_id is null or r.id = p_recurrence_id)
      and (p_category is null or r.category = p_category)
  ) u
  order by u.due, u.projected, u.name;
end;
$$;

-- Functions: signed-in users only (Supabase grants new functions to anon by
-- default, and Postgres to PUBLIC).
revoke all on function brainy_update_updated_at() from public, anon;
revoke all on function brainy_require_user() from public, anon;
revoke all on function brainy_recurrence_step(date, integer, text, integer) from public, anon;
revoke all on function brainy_next_fixed_due(date, integer, text, date) from public, anon;
revoke all on function brainy_recurrence_next_due(brainy_recurrences, date, date, date) from public, anon;
revoke all on function brainy_set_occurrence_due(uuid, date, integer) from public, anon;
revoke all on function brainy_insert_occurrence(brainy_recurrences, date) from public, anon;
revoke all on function brainy_recurrences_before_write() from public, anon;
revoke all on function brainy_recurrences_after_insert() from public, anon;
revoke all on function brainy_recurrences_after_update() from public, anon;
revoke all on function brainy_recurrences_no_delete() from public, anon;
revoke all on function brainy_todos_guard_recurrence() from public, anon;
revoke all on function brainy_create_recurrence(text, text, integer, text, text, date, integer, date, text, text, text, text, text, boolean) from public, anon;
revoke all on function brainy_recompute_open(brainy_recurrences) from public, anon;
revoke all on function brainy_update_recurrence(text, jsonb, boolean) from public, anon;
revoke all on function brainy_complete_todo(text, date, text, text, jsonb) from public, anon;
revoke all on function brainy_project_dues(brainy_recurrences, date, date, integer) from public, anon;
revoke all on function brainy_upcoming(date, date, uuid, text) from public, anon;

grant execute on function brainy_require_user() to authenticated;
grant execute on function brainy_recurrence_step(date, integer, text, integer) to authenticated;
grant execute on function brainy_next_fixed_due(date, integer, text, date) to authenticated;
grant execute on function brainy_recurrence_next_due(brainy_recurrences, date, date, date) to authenticated;
grant execute on function brainy_set_occurrence_due(uuid, date, integer) to authenticated;
grant execute on function brainy_insert_occurrence(brainy_recurrences, date) to authenticated;
grant execute on function brainy_recurrences_before_write() to authenticated;
grant execute on function brainy_recurrences_after_insert() to authenticated;
grant execute on function brainy_recurrences_after_update() to authenticated;
grant execute on function brainy_recurrences_no_delete() to authenticated;
grant execute on function brainy_todos_guard_recurrence() to authenticated;
grant execute on function brainy_create_recurrence(text, text, integer, text, text, date, integer, date, text, text, text, text, text, boolean) to authenticated;
grant execute on function brainy_recompute_open(brainy_recurrences) to authenticated;
grant execute on function brainy_update_recurrence(text, jsonb, boolean) to authenticated;
grant execute on function brainy_complete_todo(text, date, text, text, jsonb) to authenticated;
grant execute on function brainy_project_dues(brainy_recurrences, date, date, integer) to authenticated;
grant execute on function brainy_upcoming(date, date, uuid, text) to authenticated;

----------------------------------------------------------------------
-- brainy_captures
----------------------------------------------------------------------
create table if not exists brainy_captures (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  text text,
  processed_at timestamptz,
  created_at timestamptz default now()
);

create index if not exists idx_brainy_captures_user_processed
  on brainy_captures (user_id, processed_at);

alter table brainy_captures enable row level security;

drop policy if exists "Users manage own brainy_captures" on brainy_captures;
create policy "Users manage own brainy_captures" on brainy_captures
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_capture_media
----------------------------------------------------------------------
create table if not exists brainy_capture_media (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  capture_id uuid references brainy_captures(id) on delete cascade not null,
  filename text not null,
  content_type text,
  storage_path text not null,
  created_at timestamptz default now()
);

create index if not exists idx_brainy_capture_media_capture
  on brainy_capture_media (capture_id);

alter table brainy_capture_media enable row level security;

drop policy if exists "Users manage own brainy_capture_media" on brainy_capture_media;
create policy "Users manage own brainy_capture_media" on brainy_capture_media
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_scheduled_jobs  (see docs/scheduler-architecture.md)
----------------------------------------------------------------------
create table if not exists brainy_scheduled_jobs (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  name text not null,
  description text,
  enabled boolean not null default true,
  kind text not null check (kind in ('command', 'agent')),
  command text,
  prompt text,
  workdir text,
  model text,
  permission_mode text
    check (permission_mode in ('default', 'acceptEdits', 'plan', 'bypassPermissions')),
  timeout_minutes integer not null default 30 check (timeout_minutes > 0),
  trigger text not null check (trigger in ('schedule', 'capacity')),
  cron text,
  window_hours integer not null default 24 check (window_hours between 1 and 168),
  max_weekly_pct integer not null default 80 check (max_weekly_pct between 1 and 100),
  max_session_pct integer not null default 50 check (max_session_pct between 1 and 100),
  runs_per_cycle integer not null default 1 check (runs_per_cycle > 0),
  priority text not null default 'P2' check (priority in ('P0', 'P1', 'P2', 'P3')),
  starvation_hours integer check (starvation_hours > 0),
  precheck text,
  allowed_tools text[],
  disallowed_tools text[],
  run_requested_at timestamptz,
  last_run_at timestamptz,
  last_finished_at timestamptz,
  last_status text,
  last_success_at timestamptz,
  next_run_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  constraint unique_brainy_job_name unique (user_id, name),
  constraint brainy_job_has_payload check (
    (kind = 'command' and command is not null) or (kind = 'agent' and prompt is not null)
  ),
  constraint brainy_job_schedule_needs_cron check (trigger != 'schedule' or cron is not null)
);

drop trigger if exists brainy_scheduled_jobs_updated_at on brainy_scheduled_jobs;
create trigger brainy_scheduled_jobs_updated_at
  before update on brainy_scheduled_jobs
  for each row execute function brainy_update_updated_at();

alter table brainy_scheduled_jobs enable row level security;

drop policy if exists "Users manage own brainy_scheduled_jobs" on brainy_scheduled_jobs;
create policy "Users manage own brainy_scheduled_jobs" on brainy_scheduled_jobs
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_job_runs
----------------------------------------------------------------------
create table if not exists brainy_job_runs (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  job_id uuid references brainy_scheduled_jobs(id) on delete cascade not null,
  job_name text not null,
  reason text not null check (reason in ('schedule', 'capacity', 'requested')),
  status text not null
    check (status in ('running', 'succeeded', 'failed', 'timed_out', 'abandoned')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  exit_code integer,
  output_tail text,
  host text,
  pid integer,
  usage_before jsonb,
  usage_after jsonb,
  report text,
  transcript_path text,
  permission_denials jsonb,
  created_at timestamptz default now()
);

-- Columns added after the first release of the tables above (idempotent).
alter table brainy_scheduled_jobs add column if not exists precheck text;
alter table brainy_scheduled_jobs add column if not exists allowed_tools text[];
alter table brainy_scheduled_jobs add column if not exists disallowed_tools text[];
alter table brainy_job_runs add column if not exists report text;
alter table brainy_job_runs add column if not exists transcript_path text;
alter table brainy_job_runs add column if not exists permission_denials jsonb;

create index if not exists idx_brainy_job_runs_job_started
  on brainy_job_runs (job_id, started_at desc);
create index if not exists idx_brainy_job_runs_user_started
  on brainy_job_runs (user_id, started_at desc);
create index if not exists idx_brainy_job_runs_running
  on brainy_job_runs (user_id) where status = 'running';

alter table brainy_job_runs enable row level security;

drop policy if exists "Users manage own brainy_job_runs" on brainy_job_runs;
create policy "Users manage own brainy_job_runs" on brainy_job_runs
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_run_events  (audit trail: every CLI write made during a job run)
----------------------------------------------------------------------
create table if not exists brainy_run_events (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users(id) not null,
  run_id uuid references brainy_job_runs(id) on delete cascade not null,
  job_name text,
  action text not null,
  target_type text not null,
  target text,
  detail text,
  created_at timestamptz default now()
);

create index if not exists idx_brainy_run_events_run on brainy_run_events (run_id);

alter table brainy_run_events enable row level security;

drop policy if exists "Users manage own brainy_run_events" on brainy_run_events;
create policy "Users manage own brainy_run_events" on brainy_run_events
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- brainy_scheduler_state  (one row per user, written every tick)
----------------------------------------------------------------------
create table if not exists brainy_scheduler_state (
  user_id uuid references auth.users(id) primary key,
  last_tick_at timestamptz,
  host text,
  usage jsonb,
  usage_error text,
  waiting jsonb,
  starved jsonb,
  updated_at timestamptz default now()
);

drop trigger if exists brainy_scheduler_state_updated_at on brainy_scheduler_state;
create trigger brainy_scheduler_state_updated_at
  before update on brainy_scheduler_state
  for each row execute function brainy_update_updated_at();

alter table brainy_scheduler_state enable row level security;

drop policy if exists "Users manage own brainy_scheduler_state" on brainy_scheduler_state;
create policy "Users manage own brainy_scheduler_state" on brainy_scheduler_state
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

----------------------------------------------------------------------
-- Defense in depth: no anonymous access at all
-- RLS already hides every row from anon (Brainy is signed-in only);
-- revoking the grants keeps a table closed even if its policy breaks.
----------------------------------------------------------------------
revoke all on table brainy_todos from anon;
revoke all on table brainy_todo_collateral from anon;
revoke all on table brainy_knowledge from anon;
revoke all on table brainy_knowledge_attachments from anon;
revoke all on table brainy_archive_entries from anon;
revoke all on table brainy_archive_summaries from anon;
revoke all on table brainy_recurrences from anon;
revoke all on table brainy_event_kinds from anon;
revoke all on table brainy_events from anon;
revoke all on table brainy_captures from anon;
revoke all on table brainy_capture_media from anon;
revoke all on table brainy_scheduled_jobs from anon;
revoke all on table brainy_job_runs from anon;
revoke all on table brainy_run_events from anon;
revoke all on table brainy_scheduler_state from anon;

-- TRUNCATE skips RLS (and cascades to linked tables), so no signed-in user
-- may hold it. PostgREST never sends it.
revoke truncate on table brainy_todos, brainy_todo_collateral, brainy_knowledge, brainy_knowledge_attachments,
  brainy_archive_entries, brainy_archive_summaries, brainy_recurrences, brainy_event_kinds, brainy_events,
  brainy_captures, brainy_capture_media, brainy_scheduled_jobs, brainy_job_runs, brainy_run_events,
  brainy_scheduler_state from authenticated;

----------------------------------------------------------------------
-- Storage bucket for binary files
----------------------------------------------------------------------
insert into storage.buckets (id, name, public)
  values ('brainy_files', 'brainy_files', false)
  on conflict (id) do nothing;

drop policy if exists "Users manage own brainy_files" on storage.objects;
create policy "Users manage own brainy_files" on storage.objects
  for all using (
    bucket_id = 'brainy_files'
    and auth.uid()::text = (storage.foldername(name))[1]
  )
  with check (
    bucket_id = 'brainy_files'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

-- Tell PostgREST (the Supabase API) to pick up new tables and functions now.
notify pgrst, 'reload schema';
