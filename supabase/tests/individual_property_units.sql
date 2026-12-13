-- Run after 20261213000000_individual_property_units.sql. Every write rolls back.
begin;
do $$
declare
  v_item uuid; v_iar uuid; v_iar_item uuid; v_units uuid[];
  v_ris uuid; v_tx uuid; v_person text; v_office text; v_location text;
  v_index integer; v_test_key text := left(gen_random_uuid()::text,8);
begin
  insert into public.items(name,description,item_type,acquisition_cost,quantity)
  values('Property unit test '||v_test_key,'Identical equipment','material',50000,0)
  returning id into v_item;
  insert into public.iar_forms(iar_no) values('IAR-UNIT-TEST-'||v_test_key) returning id into v_iar;
  insert into public.transactions(item_id,type,quantity,source_form_type,source_form_id,remarks)
  values(v_item,'IN',3,'IAR',v_iar,'IAR-UNIT-TEST-'||v_test_key);
  insert into public.iar_items(iar_id,item_id,quantity,unit_cost,amount)
  values(v_iar,v_item,3,50000,150000) returning id into v_iar_item;
  select array_agg(id order by sequence_no) into v_units from public.property_units where iar_item_id=v_iar_item;
  if cardinality(v_units)<>3 or
    (select count(distinct property_number) from public.property_units where iar_item_id=v_iar_item)<>3 then
    raise exception 'IAR did not create three distinct physical properties';
  end if;
  for v_index in 1..3 loop
    v_person := 'Employee '||v_index; 
    v_office := 'Office '||v_index;
    v_location := 'Room '||v_index;
    insert into public.ris_forms(ris_no,office,received_by,physical_location,property_flow)
    values('RIS-UNIT-TEST-'||v_test_key||'-'||v_index,v_office,v_person,v_location,'ppe')
    returning id into v_ris;
    insert into public.transactions(item_id,type,quantity,source_form_type,source_form_id,
      source_line_id,property_unit_ids,remarks)
    values(v_item,'OUT',1,'RIS',v_ris,v_iar_item,array[v_units[v_index]],'RIS property unit test')
    returning id into v_tx;
    insert into public.ris_items(ris_id,item_id,quantity,unit_cost,transaction_id,property_unit_ids)
    values(v_ris,v_item,1,50000,v_tx,array[v_units[v_index]]);
    if v_index=1 then
      begin
        insert into public.transactions(item_id,type,quantity,source_form_type,source_form_id,
          source_line_id,property_unit_ids,remarks)
        values(v_item,'OUT',1,'RIS',v_ris,v_iar_item,array[v_units[1]],'Duplicate property issue');
        raise exception 'Duplicate property issue was incorrectly accepted';
      exception when others then
        if sqlerrm not like 'Selected property is unavailable%' then raise; end if;
      end;
    end if;
  end loop;
  if (select count(*) from public.property_units where item_id=v_item and status='issued')<>3 or
    (select count(distinct custodian_name) from public.property_units where item_id=v_item)<>3 or
    (select count(distinct physical_location) from public.property_units where item_id=v_item)<>3 or
    (select sum(unit_cost) from public.property_units where item_id=v_item)<>150000 then
    raise exception 'Issued unit identities, locations, or values were lost';
  end if;
  insert into public.accountability_events(item_id,property_unit_id,quantity,event_type,
    from_custodian,to_custodian,to_office,to_location)
  values(v_item,v_units[1],1,'transferred','Employee 1','Employee 4','Office 4','Room 4');
  if (select custodian_name from public.property_units where id=v_units[1])<>'Employee 4' or
    (select physical_location from public.property_units where id=v_units[1])<>'Room 4' or
    (select custodian_name from public.property_units where id=v_units[2])<>'Employee 2' then
    raise exception 'Transfer changed the wrong physical property';
  end if;
  insert into public.accountability_events(item_id,property_unit_id,quantity,event_type,from_custodian)
  values(v_item,v_units[1],1,'returned','Employee 4');
  insert into public.transactions(item_id,type,quantity,source_form_type,remarks)
  values(v_item,'IN',1,'RRPE','Return of physical property');
  insert into public.ris_forms(ris_no,office,received_by,physical_location,property_flow)
  values('RIS-UNIT-TEST-'||v_test_key||'-4','Office 5','Employee 5','Room 5','ppe')
  returning id into v_ris;
  insert into public.transactions(item_id,type,quantity,source_form_type,source_form_id,
    source_line_id,property_unit_ids,remarks)
  values(v_item,'OUT',1,'RIS',v_ris,v_iar_item,array[v_units[1]],'Reissue property');
  if (select custodian_name from public.property_units where id=v_units[1])<>'Employee 5' or
    (select physical_location from public.property_units where id=v_units[1])<>'Room 5' or
    (select count(*) from public.property_unit_events where property_unit_id=v_units[1]
      and event_type in ('issued','transferred','returned'))<>4 then
    raise exception 'Return and reissue did not preserve property identity';
  end if;
end;
$$;
rollback;
