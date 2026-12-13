-- One physical Semi-Ex/PPE property per row. The existing items row remains the
-- shared catalog and stock-card balance; an IAR line supplies acquisition cost.
-- Some hosted databases predate the stock-card column even when later workflow
-- tables exist. Keep the property-number fallback below for rows without one.
alter table public.items add column if not exists stock_number text;
alter table public.items add column if not exists issued_quantity numeric(14,2) not null default 0;
alter table public.items add column if not exists returned_quantity numeric(14,2) not null default 0;
alter table public.iar_forms add column if not exists fund_cluster text;

-- The property-form migration is not present in every hosted project. Supply
-- its base table before compiling the unit-aware approval function below.
create table if not exists public.ppe_documents (
  id uuid primary key default gen_random_uuid(),
  document_type text not null,
  document_no text not null,
  status text not null default 'draft',
  form_data jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id),
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (document_type, document_no)
);
alter table public.ppe_documents
  add column if not exists form_data jsonb not null default '{}'::jsonb,
  add column if not exists created_by uuid references auth.users(id),
  add column if not exists created_by_name text,
  add column if not exists status text not null default 'draft',
  add column if not exists updated_at timestamptz not null default now();
alter table public.ppe_documents drop constraint if exists ppe_documents_document_type_check;
alter table public.ppe_documents add constraint ppe_documents_document_type_check
  check (document_type in ('ppe-ledger','par','ptr','rpcppe','iirup','rlsddp','rrpe','splc','rpcsp','itr'));
alter table public.ppe_documents drop constraint if exists ppe_documents_status_check;
alter table public.ppe_documents add constraint ppe_documents_status_check
  check (status in ('draft','approved','cancelled'));
alter table public.ppe_documents enable row level security;
drop policy if exists property_documents_read_authenticated on public.ppe_documents;
create policy property_documents_read_authenticated on public.ppe_documents
  for select to authenticated using (auth.uid() is not null);
alter table public.accountability_events add column if not exists quantity numeric(14,2);

create table if not exists public.property_units (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id),
  iar_item_id uuid references public.iar_items(id),
  unit_ordinal integer,
  sequence_no integer not null,
  property_number text not null unique,
  unit_cost numeric(14,2) not null default 0,
  inventory_classification text not null check (inventory_classification in ('semi_expendable_property','ppe')),
  fund_cluster text,
  status text not null default 'available' check (status in ('available','issued','returned','lost','damaged','disposed','unreconciled')),
  custodian_name text,
  office text,
  physical_location text,
  needs_review boolean not null default false,
  acquired_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (item_id, sequence_no),
  unique (iar_item_id, unit_ordinal)
);
create index if not exists property_units_item_status_idx on public.property_units(item_id, status);
create index if not exists property_units_custodian_idx on public.property_units(custodian_name);

create table if not exists public.property_unit_events (
  id uuid primary key default gen_random_uuid(),
  property_unit_id uuid not null references public.property_units(id),
  event_type text not null,
  source_form_type text,
  source_form_id uuid,
  transaction_id uuid references public.transactions(id),
  from_custodian text,
  to_custodian text,
  from_office text,
  to_office text,
  from_location text,
  to_location text,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists property_unit_events_unit_date_idx on public.property_unit_events(property_unit_id, created_at);

create or replace function public.keep_property_classification() returns trigger
language plpgsql set search_path=public as $$
begin
  if old.inventory_classification is distinct from new.inventory_classification
    and exists(select 1 from property_units where item_id=new.id) then
    raise exception 'This catalog item has physical properties. Keep its classification and create a separate catalog item for a different class.';
  end if;
  return new;
end;
$$;
drop trigger if exists items_keep_property_classification on public.items;
create trigger items_keep_property_classification after update on public.items
for each row execute function public.keep_property_classification();

alter table public.transactions add column if not exists property_unit_ids uuid[];
alter table public.ris_forms add column if not exists approved_date date;
alter table public.ris_forms add column if not exists issued_date date;
alter table public.ris_forms add column if not exists verification_token text;
alter table public.ris_forms add column if not exists verification_code text;
alter table public.ris_forms add column if not exists document_version integer not null default 1;
alter table public.ris_forms add column if not exists verification_status text not null default 'draft';
alter table public.ris_forms add column if not exists verification_published_at timestamptz;
create unique index if not exists ris_forms_verification_token_unique on public.ris_forms(verification_token)
  where verification_token is not null;
create unique index if not exists ris_forms_verification_code_unique on public.ris_forms(verification_code)
  where verification_code is not null;
alter table public.ris_forms add column if not exists physical_location text;
alter table public.ris_forms add column if not exists fund_cluster text;
alter table public.ris_items add column if not exists unit_cost numeric(14,2) not null default 0;
alter table public.ics_items add column if not exists property_unit_ids uuid[];
alter table public.ris_items add column if not exists property_unit_ids uuid[];
alter table public.par_items add column if not exists property_unit_ids uuid[];
alter table public.accountability_events add column if not exists property_unit_id uuid references public.property_units(id);
alter table public.accountability_events add column if not exists to_office text;
alter table public.accountability_events add column if not exists to_location text;

create or replace function public.create_property_units_for_iar() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_item record;
  v_start integer;
  v_count integer;
  v_cluster text;
  v_iar_no text;
begin
  select id, stock_number, inventory_classification into v_item from items where id = new.item_id;
  if v_item.inventory_classification not in ('semi_expendable_property','ppe') then return new; end if;
  if new.quantity <> trunc(new.quantity) or new.quantity <= 0 then
    raise exception 'Semi-expendable and PPE receipts require a whole-number quantity.';
  end if;
  v_count := new.quantity::integer;
  select coalesce(nullif(btrim(fund_cluster),''),nullif(btrim(form_data->>'fund_cluster'),'')),
    iar_no into v_cluster,v_iar_no from iar_forms where id=new.iar_id;
  perform pg_advisory_xact_lock(hashtextextended('property-units:' || new.item_id::text, 0));
  select coalesce(max(sequence_no),0) into v_start from property_units where item_id = new.item_id;
  with created as (
    insert into property_units (item_id, iar_item_id, unit_ordinal, sequence_no, property_number, unit_cost, inventory_classification, fund_cluster, acquired_at)
    select new.item_id, new.id, n, v_start+n,
      coalesce(nullif(btrim(v_item.stock_number),''), left(new.item_id::text,8)) || '-' || lpad((v_start+n)::text,4,'0'),
      new.unit_cost, v_item.inventory_classification, v_cluster, new.created_at
    from generate_series(1,v_count) n returning id
  )
  insert into property_unit_events(property_unit_id,event_type,source_form_type,source_form_id,notes)
  select id,'received','IAR',new.iar_id,'IAR '||coalesce(v_iar_no,'') from created;
  return new;
end;
$$;
drop trigger if exists iar_create_property_units on public.iar_items;
create trigger iar_create_property_units after insert on public.iar_items
for each row execute function public.create_property_units_for_iar();

create or replace function public.sync_property_unit_cost() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if old.unit_cost is distinct from new.unit_cost then
    update property_units set unit_cost=new.unit_cost,updated_at=now() where iar_item_id=new.id;
    insert into property_unit_events(property_unit_id,event_type,source_form_type,source_form_id,notes)
    select id,'cost_corrected','IAR',new.iar_id,
      'Unit cost changed from '||old.unit_cost::text||' to '||new.unit_cost::text
    from property_units where iar_item_id=new.id;
  end if;
  return new;
end;
$$;
drop trigger if exists iar_sync_property_unit_cost on public.iar_items;
create trigger iar_sync_property_unit_cost after update of unit_cost on public.iar_items
for each row execute function public.sync_property_unit_cost();

-- Existing receipts get stable provisional identities. Prior assignments are
-- not inferred: an officer must reconcile the printed property numbers.
with legacy as (
  select ii.id iar_item_id, ii.item_id, ii.unit_cost, ii.created_at,
    n unit_ordinal, row_number() over (partition by ii.item_id order by ii.created_at, ii.id, n)::integer sequence_no,
    i.stock_number, i.inventory_classification,
    coalesce(nullif(btrim(f.fund_cluster),''),nullif(btrim(f.form_data->>'fund_cluster'),'')) fund_cluster,
    greatest(coalesce(i.issued_quantity,0),coalesce(active_par.quantity,0),coalesce(active_ics.quantity,0))::integer issued_count
  from public.iar_items ii
  join public.items i on i.id = ii.item_id
  join public.iar_forms f on f.id = ii.iar_id
  left join lateral (select sum(pi.quantity) quantity from public.par_items pi
    join public.par_forms pf on pf.id=pi.par_id and pf.status='issued' where pi.item_id=i.id) active_par on true
  left join lateral (select sum(ix.quantity) quantity from public.ics_items ix
    join public.ics_forms ic on ic.id=ix.ics_id and ic.status in ('issued','approved') where ix.item_id=i.id) active_ics on true
  cross join lateral generate_series(1, greatest(0, trunc(ii.quantity)::integer)) n
  where i.inventory_classification in ('semi_expendable_property','ppe')
    and ii.quantity = trunc(ii.quantity)
)
insert into public.property_units (item_id,iar_item_id,unit_ordinal,sequence_no,property_number,unit_cost,inventory_classification,fund_cluster,status,needs_review,acquired_at)
select item_id,iar_item_id,unit_ordinal,sequence_no,
  coalesce(nullif(btrim(stock_number),''),left(item_id::text,8)) || '-' || lpad(sequence_no::text,4,'0'),
  unit_cost, inventory_classification, fund_cluster, case when sequence_no <= issued_count then 'unreconciled' else 'available' end,
  true, created_at
from legacy
on conflict (iar_item_id,unit_ordinal) do nothing;

-- Some older catalog rows have a balance but no linked IAR. Show those units
-- in the register for reconciliation instead of silently omitting them.
insert into public.property_units(item_id,sequence_no,property_number,unit_cost,inventory_classification,status,needs_review)
select i.id,n,coalesce(nullif(btrim(i.stock_number),''),left(i.id::text,8)) || '-' || lpad(n::text,4,'0'),
  i.acquisition_cost,i.inventory_classification,
  case when n<=greatest(coalesce(i.issued_quantity,0),coalesce(active_par.quantity,0),coalesce(active_ics.quantity,0))
    then 'unreconciled' else 'available' end,true
from public.items i
left join lateral (select sum(pi.quantity) quantity from public.par_items pi
  join public.par_forms pf on pf.id=pi.par_id and pf.status='issued' where pi.item_id=i.id) active_par on true
left join lateral (select sum(ii.quantity) quantity from public.ics_items ii
  join public.ics_forms ic on ic.id=ii.ics_id and ic.status in ('issued','approved') where ii.item_id=i.id) active_ics on true
cross join lateral generate_series(1,greatest(0,trunc(i.quantity+greatest(coalesce(i.issued_quantity,0),
  coalesce(active_par.quantity,0),coalesce(active_ics.quantity,0)))::integer)) n
where i.inventory_classification in ('semi_expendable_property','ppe')
  and i.quantity+greatest(coalesce(i.issued_quantity,0),coalesce(active_par.quantity,0),coalesce(active_ics.quantity,0))
    =trunc(i.quantity+greatest(coalesce(i.issued_quantity,0),coalesce(active_par.quantity,0),coalesce(active_ics.quantity,0)))
  and not exists(select 1 from public.iar_items ii where ii.item_id=i.id)
on conflict (item_id,sequence_no) do nothing;

create or replace function public.record_property_unit_issue() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_unit record;
  v_ris record;
  v_id uuid;
begin
  if upper(coalesce(new.source_form_type,'')) <> 'RIS' or new.type <> 'OUT' then return new; end if;
  if not exists (select 1 from items where id=new.item_id and inventory_classification in ('semi_expendable_property','ppe')) then return new; end if;
  if new.quantity <> trunc(new.quantity) or cardinality(coalesce(new.property_unit_ids,'{}'::uuid[])) <> new.quantity::integer then
    raise exception 'Select one distinct physical property for each Semi-expendable/PPE unit issued.';
  end if;
  if (select count(distinct x) from unnest(new.property_unit_ids) x) <> cardinality(new.property_unit_ids) then
    raise exception 'The same physical property cannot be issued twice.';
  end if;
  select office, received_by, requested_by, physical_location, ris_no, fund_cluster into v_ris from ris_forms where id=new.source_form_id::uuid;
  if not found then raise exception 'Property issuance requires a saved RIS.'; end if;
  for v_id in select unnest(new.property_unit_ids) loop
    select * into v_unit from property_units where id=v_id for update;
    if not found or v_unit.item_id <> new.item_id or v_unit.status not in ('available','returned') or v_unit.needs_review then
      raise exception 'Selected property is unavailable or belongs to another catalog item.';
    end if;
    if new.source_line_id is not null and v_unit.iar_item_id is distinct from new.source_line_id::uuid then
      raise exception 'Selected property does not belong to the chosen IAR price lot.';
    end if;
    if nullif(btrim(v_unit.fund_cluster),'') is not null and nullif(btrim(v_ris.fund_cluster),'') is not null
      and upper(btrim(v_unit.fund_cluster)) <> upper(btrim(v_ris.fund_cluster)) then
      raise exception 'Selected property belongs to a different fund cluster.';
    end if;
    update property_units set status='issued', custodian_name=coalesce(nullif(v_ris.received_by,''),v_ris.requested_by),
      office=v_ris.office, physical_location=coalesce(nullif(v_ris.physical_location,''),v_ris.office),
      needs_review=false, updated_at=now() where id=v_id;
    insert into property_unit_events (property_unit_id,event_type,source_form_type,source_form_id,transaction_id,
      from_custodian,to_custodian,from_office,to_office,from_location,to_location,notes)
    values (v_id,'issued','RIS',new.source_form_id::uuid,new.id,v_unit.custodian_name,
      coalesce(nullif(v_ris.received_by,''),v_ris.requested_by),v_unit.office,v_ris.office,
      v_unit.physical_location,coalesce(nullif(v_ris.physical_location,''),v_ris.office),'RIS '||coalesce(v_ris.ris_no,''));
  end loop;
  update items set issued_quantity=coalesce(issued_quantity,0)+new.quantity,
    accountability_status='issued' where id=new.item_id;
  return new;
end;
$$;
drop trigger if exists transaction_issue_property_units on public.transactions;
create trigger transaction_issue_property_units after insert on public.transactions
for each row execute function public.record_property_unit_issue();

create or replace function public.apply_property_unit_accountability_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_unit record; v_next_status text;
begin
  if new.property_unit_id is null then return new; end if;
  select * into v_unit from property_units where id=new.property_unit_id for update;
  if not found or v_unit.item_id <> new.item_id then raise exception 'Accountability event references the wrong property.'; end if;
  if v_unit.status <> 'issued' then raise exception 'Only an issued physical property can be transferred, returned, or reported lost.'; end if;
  v_next_status := case new.event_type when 'transferred' then 'issued' when 'returned' then 'returned'
    when 'lost' then 'lost' when 'damaged' then 'damaged' when 'disposed' then 'disposed' else v_unit.status end;
  update property_units set status=v_next_status,
    custodian_name=case when new.event_type='transferred' then new.to_custodian when new.event_type='returned' then null else custodian_name end,
    office=case when new.event_type='transferred' then coalesce(nullif(btrim(new.to_office),''),office) when new.event_type='returned' then null else office end,
    physical_location=case when new.event_type='transferred' then coalesce(nullif(btrim(new.to_location),''),physical_location) when new.event_type='returned' then null else physical_location end,
    needs_review=false, updated_at=now() where id=new.property_unit_id;
  if new.event_type in ('returned','lost','damaged','disposed') then
    update items set issued_quantity=greatest(coalesce(issued_quantity,0)-1,0),
      returned_quantity=case when new.event_type='returned' then coalesce(returned_quantity,0)+1 else returned_quantity end
    where id=new.item_id;
  end if;
  insert into property_unit_events(property_unit_id,event_type,source_form_type,source_form_id,from_custodian,to_custodian,
    from_office,to_office,from_location,to_location,notes)
  values (new.property_unit_id,new.event_type,'ACCOUNTABILITY',null,v_unit.custodian_name,new.to_custodian,
    v_unit.office,case when new.event_type='transferred' then new.to_office else null end,
    v_unit.physical_location,case when new.event_type='transferred' then new.to_location else null end,
    concat_ws(' | ',new.reference_no,new.notes));
  return new;
end;
$$;
drop trigger if exists accountability_update_property_unit on public.accountability_events;
create trigger accountability_update_property_unit after insert on public.accountability_events
for each row execute function public.apply_property_unit_accountability_event();

create or replace function public.assign_par_property_units() returns trigger
language plpgsql security definer set search_path=public as $$
declare v_par record; v_unit record; v_id uuid;
begin
  if cardinality(coalesce(new.property_unit_ids,'{}'::uuid[]))=0 then return new; end if;
  if new.quantity <> cardinality(new.property_unit_ids) then
    raise exception 'PAR quantity must equal its selected physical property count.';
  end if;
  select accountable_person,office,par_no into v_par from par_forms where id=new.par_id;
  for v_id in select unnest(new.property_unit_ids) loop
    select * into v_unit from property_units where id=v_id for update;
    if not found or v_unit.item_id <> new.item_id or v_unit.needs_review or v_unit.status <> 'issued' then
      raise exception 'PAR references an unavailable or unrelated physical property.';
    end if;
    if v_unit.status='issued' and nullif(v_unit.custodian_name,'') is distinct from nullif(v_par.accountable_person,'') then
      raise exception 'Property is already assigned to a different accountable person.';
    end if;
    if exists(select 1 from par_items pi join par_forms pf on pf.id=pi.par_id
      where pi.id<>new.id and pf.status='issued' and pi.property_unit_ids @> array[v_id]) then
      raise exception 'Property already has an active PAR.';
    end if;
    update property_units set status='issued',custodian_name=v_par.accountable_person,office=v_par.office,
      physical_location=coalesce(physical_location,v_par.office),updated_at=now() where id=v_id;
    insert into property_unit_events(property_unit_id,event_type,source_form_type,source_form_id,
      from_custodian,to_custodian,from_office,to_office,from_location,to_location,notes)
    values(v_id,'acknowledged','PAR',new.par_id,v_unit.custodian_name,v_par.accountable_person,
      v_unit.office,v_par.office,v_unit.physical_location,coalesce(v_unit.physical_location,v_par.office),
      'PAR '||coalesce(v_par.par_no,''));
  end loop;
  return new;
end;
$$;
drop trigger if exists par_assign_property_units on public.par_items;
create trigger par_assign_property_units after insert on public.par_items
for each row execute function public.assign_par_property_units();

create or replace function public.validate_property_unit_line() returns trigger
language plpgsql security definer set search_path=public as $$
declare v_is_property boolean; v_ids uuid[];
begin
  select inventory_classification in ('semi_expendable_property','ppe') into v_is_property
  from items where id=new.item_id;
  v_ids := coalesce(new.property_unit_ids,'{}'::uuid[]);
  if v_is_property then
    if new.quantity <> trunc(new.quantity) or new.quantity <> cardinality(v_ids)
      or (select count(distinct x) from unnest(v_ids) x) <> cardinality(v_ids) then
      raise exception 'Link one distinct physical property to each property form unit.';
    end if;
    if exists(select 1 from unnest(v_ids) x left join property_units p on p.id=x
      where p.id is null or p.item_id<>new.item_id) then
      raise exception 'Property form contains a number from another catalog item.';
    end if;
    if exists(select 1 from unnest(v_ids) x join property_units p on p.id=x
      where p.unit_cost is distinct from new.unit_cost) then
      raise exception 'Property form unit cost must match each property acquisition value.';
    end if;
    if tg_table_name='ics_items' then
      if exists(select 1 from unnest(v_ids) x join property_units p on p.id=x
        join ics_forms f on f.id=new.ics_id
        where p.status<>'issued' or p.needs_review
          or nullif(p.custodian_name,'') is distinct from nullif(f.custodian_name,'')) then
        raise exception 'ICS requires an issued property assigned to the named custodian.';
      end if;
      if exists(select 1 from unnest(v_ids) x join ics_items ii on ii.property_unit_ids @> array[x]
        join ics_forms f on f.id=ii.ics_id and f.status='issued') then
        raise exception 'Property already has an active ICS.';
      end if;
    end if;
  elsif cardinality(v_ids)>0 then
    raise exception 'Supplies do not use individual property numbers.';
  end if;
  return new;
end;
$$;
drop trigger if exists ris_validate_property_units on public.ris_items;
create trigger ris_validate_property_units before insert on public.ris_items
for each row execute function public.validate_property_unit_line();
drop trigger if exists ics_validate_property_units on public.ics_items;
create trigger ics_validate_property_units before insert on public.ics_items
for each row execute function public.validate_property_unit_line();
drop trigger if exists par_validate_property_units on public.par_items;
create trigger par_validate_property_units before insert on public.par_items
for each row execute function public.validate_property_unit_line();

alter table public.property_units enable row level security;
alter table public.property_unit_events enable row level security;
drop policy if exists property_units_read on public.property_units;
drop policy if exists property_unit_events_read on public.property_unit_events;
create policy property_units_read on public.property_units for select to authenticated using (auth.uid() is not null);
create policy property_unit_events_read on public.property_unit_events for select to authenticated using (auth.uid() is not null);

create or replace function public.update_property_unit(p_id uuid, p_property_number text, p_status text,
  p_custodian text, p_office text, p_location text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_before property_units%rowtype; v_after property_units%rowtype;
begin
  if auth.uid() is not null and not public.can_write_inventory(auth.uid()) then
    raise exception 'You do not have permission to update property records.';
  end if;
  select * into v_before from property_units where id=p_id for update;
  if not found then raise exception 'Property record was not found.'; end if;
  if not v_before.needs_review and (p_status is distinct from v_before.status
    or nullif(btrim(p_custodian),'') is distinct from v_before.custodian_name
    or nullif(btrim(p_office),'') is distinct from v_before.office) then
    raise exception 'Use a property issuance or transfer form to change accountability.';
  end if;
  if nullif(btrim(p_property_number),'') is null then raise exception 'Property number is required.'; end if;
  if p_status not in ('available','issued','returned','lost','damaged','disposed') then
    raise exception 'Choose a resolved property status.';
  end if;
  if p_status='issued' and (nullif(btrim(p_custodian),'') is null or nullif(btrim(p_office),'') is null) then
    raise exception 'Issued property requires an accountable person and office.';
  end if;
  update property_units set property_number=btrim(p_property_number),status=p_status,
    custodian_name=nullif(btrim(p_custodian),''),office=nullif(btrim(p_office),''),
    physical_location=nullif(btrim(p_location),''),needs_review=false,updated_at=now()
  where id=p_id returning * into v_after;
  update items set
    quantity=greatest(coalesce(quantity,0)
      + case when v_after.status in ('available','returned') then 1 else 0 end
      - case when v_before.status in ('available','returned') then 1 else 0 end,0),
    issued_quantity=(select count(*) from property_units
      where item_id=v_before.item_id and status in ('issued','unreconciled'))
  where id=v_before.item_id;
  insert into property_unit_events(property_unit_id,event_type,from_custodian,to_custodian,from_office,to_office,
    from_location,to_location,notes)
  values(p_id,'reconciled',v_before.custodian_name,v_after.custodian_name,v_before.office,v_after.office,
    v_before.physical_location,v_after.physical_location,
    case when v_before.needs_review then 'Historical property reconciled' else 'Property details updated' end);
  return to_jsonb(v_after);
end;
$$;
revoke all on function public.update_property_unit(uuid,text,text,text,text,text) from public, anon;
grant execute on function public.update_property_unit(uuid,text,text,text,text,text) to authenticated, service_role;

-- Replace the legacy item-level approval with unit-aware posting. All changes
-- remain in one database transaction, including the event and PAR updates.
create or replace function public.approve_ppe_document(p_document_id uuid, p_actor_id uuid default null,
  p_actor_name text default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  v_doc ppe_documents%rowtype; v_form jsonb; v_line jsonb;
  v_item_id uuid; v_unit_id uuid; v_par_id uuid; v_par_no text;
  v_event text; v_from text; v_to text; v_notes text;
begin
  if auth.uid() is not null and not public.can_write_inventory(auth.uid()) then
    raise exception 'You do not have permission to approve property forms.';
  end if;
  select * into v_doc from ppe_documents where id=p_document_id for update;
  if not found then raise exception 'Property form not found.'; end if;
  if v_doc.status='approved' then return to_jsonb(v_doc); end if;
  if v_doc.status<>'draft' then raise exception 'Only a draft property form can be approved.'; end if;
  v_form := v_doc.form_data;
  if v_doc.document_type='par' then
    insert into par_forms(par_no,accountable_person,office,created_by,created_by_name)
    values(v_doc.document_no,coalesce(v_form->>'accountablePerson',''),nullif(v_form->>'office',''),
      coalesce(p_actor_id,nullif(v_doc.created_by::text,'')::uuid),coalesce(p_actor_name,v_doc.created_by_name))
    on conflict(par_no) do update set accountable_person=excluded.accountable_person,office=excluded.office
    returning id into v_par_id;
  end if;
  if v_doc.document_type in ('par','ptr','itr','iirup','rlsddp','rrpe') then
    for v_line in select value from jsonb_array_elements(coalesce(v_form->'items','[]'::jsonb)) loop
      v_item_id := nullif(v_line->>'itemId','')::uuid;
      v_unit_id := nullif(v_line->>'propertyUnitId','')::uuid;
      if v_item_id is null or v_unit_id is null or coalesce(nullif(v_line->>'quantity','')::numeric,1)<>1 then
        raise exception 'Each property form row must select one physical property.';
      end if;
      if not exists(select 1 from property_units where id=v_unit_id and item_id=v_item_id) then
        raise exception 'Property number does not match the selected catalog item.';
      end if;
      if v_doc.document_type='par' then
        if not exists(select 1 from par_items where par_id=v_par_id and property_unit_ids @> array[v_unit_id]) then
          insert into par_items(par_id,item_id,quantity,unit_cost,remarks,property_unit_ids)
          values(v_par_id,v_item_id,1,coalesce(nullif(v_line->>'unitCost','')::numeric,0),
            nullif(v_line->>'remarks',''),array[v_unit_id]);
        end if;
        continue;
      end if;
      v_event := case when v_doc.document_type in ('ptr','itr') then 'transferred'
        when v_doc.document_type='rrpe' then 'returned' when v_doc.document_type='iirup' then 'disposed'
        when v_form->>'propertyStatus' in ('Lost','Stolen') then 'lost'
        when v_form->>'propertyStatus'='Destroyed' then 'disposed' else 'damaged' end;
      v_from := coalesce(v_form->>'fromAccountableOfficer',v_form->>'accountableOfficer',v_form->>'returnedBy');
      v_to := case when v_event='transferred' then v_form->>'toAccountableOfficer'
        when v_event='returned' then coalesce(v_form->>'receivedBy','Property Custodian') else null end;
      v_notes := nullif(concat_ws(' | ',nullif(v_form->>'circumstances',''),
        nullif(v_form->>'reasonForTransfer',''),nullif(v_line->>'remarks','')),'');
      insert into accountability_events(item_id,property_unit_id,quantity,event_type,reference_no,
        reported_by,from_custodian,to_custodian,to_office,to_location,notes,created_by,created_by_name)
      values(v_item_id,v_unit_id,1,v_event,v_doc.document_no,coalesce(p_actor_name,v_doc.created_by_name),
        v_from,v_to,nullif(v_form->>'toOffice',''),nullif(v_form->>'toLocation',''),v_notes,
        coalesce(p_actor_id,nullif(v_doc.created_by::text,'')::uuid),coalesce(p_actor_name,v_doc.created_by_name));
      if v_doc.document_type='ptr' then
        update par_forms set status='cancelled' where status='issued' and id in
          (select par_id from par_items where property_unit_ids @> array[v_unit_id]);
        v_par_no := v_doc.document_no || '-PAR';
        insert into par_forms(par_no,accountable_person,office,created_by,created_by_name)
        values(v_par_no,coalesce(v_to,''),nullif(v_form->>'toOffice',''),
          coalesce(p_actor_id,nullif(v_doc.created_by::text,'')::uuid),coalesce(p_actor_name,v_doc.created_by_name))
        on conflict(par_no) do update set accountable_person=excluded.accountable_person,office=excluded.office
        returning id into v_par_id;
        if not exists(select 1 from par_items where par_id=v_par_id and property_unit_ids @> array[v_unit_id]) then
          insert into par_items(par_id,item_id,quantity,unit_cost,remarks,property_unit_ids)
          values(v_par_id,v_item_id,1,coalesce(nullif(v_line->>'unitCost','')::numeric,0),
            nullif(v_line->>'remarks',''),array[v_unit_id]);
        end if;
      elsif v_doc.document_type='rrpe' then
        update par_forms set status='returned' where status='issued' and id in
          (select par_id from par_items where property_unit_ids @> array[v_unit_id]);
        update items set accountability_status='returned' where id=v_item_id;
        insert into transactions(item_id,type,quantity,staff_name,remarks,source_form_type,source_form_id)
        values(v_item_id,'IN',1,coalesce(p_actor_name,v_doc.created_by_name),
          'RRPE '||v_doc.document_no||' | Return from '||coalesce(v_form->>'returnedBy',''),'RRPE',p_document_id);
      elsif v_doc.document_type in ('iirup','rlsddp') then
        update par_forms set status='cancelled' where status='issued' and id in
          (select par_id from par_items where property_unit_ids @> array[v_unit_id]);
        update items set accountability_status=case when v_event='lost' then 'lost'
          when v_event='damaged' then 'damaged' else 'disposed' end where id=v_item_id;
      end if;
    end loop;
  end if;
  update ppe_documents set status='approved',updated_at=now() where id=p_document_id returning * into v_doc;
  return to_jsonb(v_doc);
end;
$$;
revoke all on function public.approve_ppe_document(uuid,uuid,text) from public, anon;
grant execute on function public.approve_ppe_document(uuid,uuid,text) to authenticated, service_role;

create or replace function public.post_property_ris(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  v_form jsonb := p_payload->'form'; v_flow text := p_payload->>'property_flow';
  v_ris ris_forms%rowtype; v_line jsonb; v_ids uuid[]; v_qty numeric;
  v_tx_id uuid; v_form_id uuid; v_custodian text; v_remarks text;
begin
  if v_flow not in ('semi-expendable','ppe') then raise exception 'Property flow is required.'; end if;
  if auth.uid() is not null and not coalesce(public.user_can_access_form(auth.uid(),
    case when v_flow='ppe' then 'ppe_ris' else 'semi_ris' end),false) then
    raise exception 'You do not have permission to issue property.';
  end if;
  if nullif(v_form->>'ris_no','') is null or nullif(v_form->>'office','') is null
    or nullif(v_form->>'received_by','') is null then raise exception 'RIS number, office, and receiver are required.'; end if;
  insert into ris_forms(ris_no,fund_cluster,office,physical_location,purpose,requested_by,approved_by,
    issued_by,received_by,approved_date,issued_date,verification_token,verification_code,
    document_version,verification_status,verification_published_at,created_by,created_by_name,
    status,priority,property_flow)
  values(v_form->>'ris_no',nullif(v_form->>'fund_cluster',''),v_form->>'office',nullif(v_form->>'physical_location',''),
    nullif(v_form->>'purpose',''),nullif(v_form->>'requested_by',''),nullif(v_form->>'approved_by',''),
    nullif(v_form->>'issued_by',''),nullif(v_form->>'received_by',''),nullif(v_form->>'approved_date','')::date,
    nullif(v_form->>'issued_date','')::date,nullif(v_form->>'verification_token',''),
    nullif(v_form->>'verification_code',''),coalesce(nullif(v_form->>'document_version','')::integer,1),
    'issued',coalesce(nullif(v_form->>'verification_published_at','')::timestamptz,now()),
    nullif(v_form->>'created_by','')::uuid,nullif(v_form->>'created_by_name',''),'pending',
    coalesce(nullif(v_form->>'priority',''),'normal'),v_flow) returning * into v_ris;
  v_custodian := coalesce(v_ris.received_by,v_ris.requested_by);
  if v_flow='ppe' then
    insert into par_forms(par_no,ris_id,accountable_person,office,created_by,created_by_name)
    values('PAR-'||v_ris.ris_no,v_ris.id,v_custodian,v_ris.office,v_ris.created_by,v_ris.created_by_name)
    returning id into v_form_id;
  else
    insert into ics_forms(ics_no,ris_id,custodian_name,office,created_by,created_by_name)
    values('ICS-'||v_ris.ris_no,v_ris.id,v_custodian,v_ris.office,v_ris.created_by,v_ris.created_by_name)
    returning id into v_form_id;
  end if;
  if jsonb_array_length(coalesce(p_payload->'segments','[]'::jsonb))=0 then
    raise exception 'Add physical properties to the RIS.';
  end if;
  for v_line in select value from jsonb_array_elements(p_payload->'segments') loop
    v_ids := array(select value::uuid from jsonb_array_elements_text(coalesce(v_line->'property_unit_ids','[]'::jsonb)));
    v_qty := nullif(v_line->>'quantity','')::numeric;
    if v_qty is null or v_qty<=0 or v_qty<>trunc(v_qty) or v_qty<>cardinality(v_ids) then
      raise exception 'Each RIS property segment must identify every physical unit.';
    end if;
    v_remarks := concat_ws(' | ','RIS '||v_ris.ris_no,'Fund Cluster: '||coalesce(v_ris.fund_cluster,''),
      'Office: '||v_ris.office,case when v_ris.physical_location is not null then 'Location: '||v_ris.physical_location end,
      case when v_ris.purpose is not null then 'Purpose: '||v_ris.purpose end,
      nullif(v_line->>'remarks',''));
    insert into transactions(item_id,type,quantity,staff_id,staff_name,source_form_type,source_form_id,
      source_line_id,property_unit_ids,remarks)
    values((v_line->>'item_id')::uuid,'OUT',v_qty,v_ris.created_by,v_ris.created_by_name,'RIS',v_ris.id,
      nullif(v_line->>'source_line_id','')::uuid,v_ids,v_remarks) returning id into v_tx_id;
    insert into ris_items(ris_id,item_id,quantity,unit_cost,remarks,transaction_id,property_unit_ids)
    values(v_ris.id,(v_line->>'item_id')::uuid,v_qty,coalesce(nullif(v_line->>'unit_cost','')::numeric,0),
      nullif(v_line->>'remarks',''),v_tx_id,v_ids);
    if v_flow='ppe' then
      insert into par_items(par_id,item_id,quantity,unit_cost,remarks,property_unit_ids)
      values(v_form_id,(v_line->>'item_id')::uuid,v_qty,coalesce(nullif(v_line->>'unit_cost','')::numeric,0),
        nullif(v_line->>'remarks',''),v_ids);
    else
      insert into ics_items(ics_id,item_id,quantity,unit_cost,remarks,property_unit_ids)
      values(v_form_id,(v_line->>'item_id')::uuid,v_qty,coalesce(nullif(v_line->>'unit_cost','')::numeric,0),
        nullif(v_line->>'remarks',''),v_ids);
    end if;
  end loop;
  return to_jsonb(v_ris);
end;
$$;
revoke all on function public.post_property_ris(jsonb) from public, anon;
grant execute on function public.post_property_ris(jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
