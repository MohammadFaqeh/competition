-- إصلاحات الجولة الثانية من الفحص (2026-12-16) — قرارات الإدارة المسجّلة بـ CLAUDE.md §10.
-- آمن لإعادة التشغيل أكثر من مرة. يُنفَّذ بعد كل ملفات supabase/*.sql الحالية.
--
-- 1) diwan_committee_load_state: كل لجنة بتستلم بس طلاب جنسها (كانت بترجع كل ملف الديوان لأي لجنة).
-- 2) diwan_committee_claim_student: (أ) ما في امتحان ديوان جديد بدون جولة مفتوحة، (ب) لجنة ما بتمتحن طالب من الجنس الآخر.
--    النسخة الأساس: diwan-female-committees-open.sql (الأحدث) — كل الفحوص منقولة حرفياً + الشرطين الجداد.
-- 3) diwan_transfer_participant_core: النقل بين لجان نفس الجنس فقط.
--    النسخة الأساس: diwan-sub-admin-supervisor-view.sql — منقولة حرفياً + فحص الجنس.
-- 4) committee_login: جهاز واحد لكل رمز (الدخول الجديد بيلغي جلسة نفس الرمز ونفس الدور على الجهاز القديم).
--    النسخة الأساس: granular-permissions-core.sql (هي المطبّقة حالياً: الحقول المرجَعة مطابقة) + سطر الحذف
--    من single-session-login.sql، يلي انمسح لما انطبّقت النسخة الأحدث فوقه.
-- 5) staff_reopen_exam_session: الأدمن/المشرف/المسؤول الفرعي (ضمن جنس حسابه) بيرجّع امتحان معتمد للجنة
--    لتكمل أو تصحّح، مع حفظ العلامة القديمة بسجل التعديلات وسجل النشاط.

-- ===== 1 =====
create or replace function public.diwan_committee_load_state(p_token text)
returns jsonb language plpgsql security definer set search_path=public,extensions
as $$
declare v_committee public.committees; v_payload jsonb; v_examined text[]; v_parts jsonb; v_ids text[];
begin
  v_committee=public.committee_from_token(p_token);
  if v_committee.id is null then raise exception 'انتهت جلسة اللجنة'; end if;
  select payload into v_payload from public.diwan_state where id=1;
  if v_payload is null then return '{}'::jsonb; end if;
  select coalesce(array_agg(distinct participant_id),'{}') into v_examined
    from public.diwan_exam_sessions where committee_id=v_committee.id;
  select coalesce(jsonb_agg(item),'[]'::jsonb) into v_parts
  from jsonb_array_elements(coalesce(v_payload->'participants','[]')) item
  where item->>'id'=any(v_examined)
     or coalesce(item->>'transferCommitteeId','')=v_committee.id::text
     or (coalesce(item->>'transferCommitteeId','')=''
         and v_committee.responsible_gender is not null
         and coalesce(nullif(item->>'gender',''),'أنثى')=v_committee.responsible_gender);
  select coalesce(array_agg(item->>'id'),'{}') into v_ids from jsonb_array_elements(v_parts) item;
  v_payload=jsonb_set(v_payload,'{participants}',v_parts,true);
  v_payload=jsonb_set(v_payload,'{draws}',(
    select coalesce(jsonb_agg(d),'[]'::jsonb) from jsonb_array_elements(coalesce(v_payload->'draws','[]')) d
    where d->>'participantId'=any(v_ids)),true);
  return v_payload;
end $$;
grant execute on function public.diwan_committee_load_state(text) to anon,authenticated;

-- ===== 2 =====
create or replace function public.diwan_committee_claim_student(
  p_token text,p_participant_id text,p_draw_id text,p_stage smallint,p_level smallint,p_level_name text default null
) returns public.diwan_exam_sessions language plpgsql security definer set search_path=public,extensions
as $$
declare v_committee public.committees; v_session public.diwan_exam_sessions; v_active_name text; v_transfer_committee_id text; v_gender text; v_withdrawn text;
begin
  v_committee=public.committee_from_token(p_token);
  if v_committee.id is null then raise exception 'انتهت جلسة اللجنة'; end if;
  select p.name into v_active_name
  from public.diwan_exam_sessions es
  left join lateral (
    select item->>'name' as name from public.diwan_state ds,
      jsonb_array_elements(coalesce(ds.payload->'participants','[]')) item
    where ds.id=1 and item->>'id'=es.participant_id limit 1
  ) p on true
  where es.committee_id=v_committee.id and es.status='in_progress' and es.draw_id<>p_draw_id
  limit 1;
  if v_active_name is not null then
    raise exception 'لجنتكم تختبر حاليًا «%» — أنهوا أو ألغوا اختباره أولاً قبل بدء متسابق جديد',v_active_name;
  end if;
  select item->>'transferCommitteeId',item->>'gender',item->>'withdrawn' into v_transfer_committee_id,v_gender,v_withdrawn
  from public.diwan_state ds, jsonb_array_elements(coalesce(ds.payload->'participants','[]')) item
  where ds.id=1 and item->>'id'=p_participant_id limit 1;
  if v_withdrawn='true' then raise exception 'هذا المتسابق منسحب — لا يمكن بدء اختباره'; end if;
  -- جديد: لجنة ما بتمتحن طالب/ة من الجنس الآخر، إلا إذا نقلته الإدارة صراحة لهاي اللجنة.
  if coalesce(v_transfer_committee_id,'')<>v_committee.id::text
     and v_committee.responsible_gender is not null
     and coalesce(nullif(v_gender,''),'أنثى')<>v_committee.responsible_gender then
    raise exception 'هذا المتسابق ليس من جنس لجنتكم';
  end if;
  if not (p_level=any(v_committee.levels))
     and coalesce(v_transfer_committee_id,'')<>v_committee.id::text
     and not (v_committee.responsible_gender='أنثى' and coalesce(v_gender,'')<>'ذكر' and coalesce(v_transfer_committee_id,'')='') then
    raise exception 'هذا المستوى غير مخصص لهذه اللجنة';
  end if;
  select * into v_session from public.diwan_exam_sessions where draw_id=p_draw_id;
  if v_session.id is not null and v_session.committee_id<>v_committee.id then raise exception 'بدأت لجنة أخرى امتحان هذا المتسابق'; end if;
  if v_session.id is null then
    -- جديد: امتحان ديوان جديد بيحتاج جولة مفتوحة (استكمال امتحان بلّش قبل ما تنسكّر الجولة مسموح).
    if not exists(
      select 1 from public.diwan_state ds,jsonb_array_elements(coalesce(ds.payload->'config'->'rounds','[]')) r
      where ds.id=1 and coalesce(r->>'closedAt','')='' and coalesce(r->>'cancelled','false')<>'true'
    ) then
      raise exception 'لا توجد جولة مفتوحة في ديوان الحفاظ — يجب أن تفتح الإدارة جولة أولًا';
    end if;
    insert into public.diwan_exam_sessions(participant_id,draw_id,committee_id,stage,level,level_name)
    values(p_participant_id,p_draw_id,v_committee.id,p_stage,p_level,p_level_name) returning * into v_session;
  end if;
  return v_session;
end $$;
grant execute on function public.diwan_committee_claim_student(text,text,text,smallint,smallint,text) to anon,authenticated;

-- ===== 3 =====
create or replace function public.diwan_transfer_participant_core(p_participant_id text,p_committee_id uuid,p_actor text default null)
returns jsonb language plpgsql security definer set search_path=public,extensions
as $$
declare v_payload jsonb; v_participant jsonb; v_to_name text; v_current_stage int; v_current_draw_id text; v_session public.diwan_exam_sessions; v_to_gender text;
begin
  select payload into v_payload from public.diwan_state where id=1 for update;
  v_payload=coalesce(v_payload,'{}'::jsonb);
  select item into v_participant from jsonb_array_elements(coalesce(v_payload->'participants','[]')) item
    where item->>'id'=p_participant_id limit 1;
  if v_participant is null then raise exception 'المتسابق غير موجود'; end if;
  if p_committee_id is not null then
    select name,responsible_gender into v_to_name,v_to_gender from public.committees where id=p_committee_id and active;
    if v_to_name is null then raise exception 'اللجنة الهدف غير موجودة أو غير مفعّلة'; end if;
    -- جديد: النقل بين لجان نفس الجنس فقط (قرار الإدارة).
    if v_to_gender is not null and v_to_gender<>coalesce(nullif(v_participant->>'gender',''),'أنثى') then
      raise exception 'لا يمكن نقل المتسابق إلى لجنة من الجنس الآخر';
    end if;
  end if;
  v_current_stage=coalesce((v_participant->>'stage')::int,1);
  select item->>'id' into v_current_draw_id from jsonb_array_elements(coalesce(v_payload->'draws','[]')) item
    where item->>'participantId'=p_participant_id and (item->>'stage')::int=v_current_stage
    order by (item->>'createdAt') desc limit 1;
  if v_current_draw_id is not null then
    select * into v_session from public.diwan_exam_sessions where draw_id=v_current_draw_id;
    if v_session.id is not null and v_session.status='final' then
      raise exception 'لا يمكن نقل متسابق اعتُمدت نتيجة مرحلته الحالية بالفعل';
    end if;
    if v_session.id is not null then delete from public.diwan_exam_sessions where id=v_session.id; end if;
  end if;
  v_payload=jsonb_set(v_payload,'{participants}',(
    select jsonb_agg(case when item->>'id'=p_participant_id
      then jsonb_set(item,'{transferCommitteeId}',coalesce(to_jsonb(p_committee_id::text),'null'::jsonb),true)
      else item end)
    from jsonb_array_elements(v_payload->'participants') item
  ),true);
  update public.diwan_state set payload=v_payload,updated_at=now(),updated_by=auth.uid() where id=1;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,details)
    values(auth.uid(),'transfer_diwan_participant','participant',p_participant_id,
      jsonb_build_object('participant_name',v_participant->>'name','to_committee_id',p_committee_id,'to_committee_name',v_to_name)||case when p_actor is null then '{}'::jsonb else jsonb_build_object('actor',p_actor) end);
  perform public.record_transfer_notifications(p_participant_id,v_participant->>'name',null,p_committee_id);
  return v_payload;
end $$;
revoke execute on function public.diwan_transfer_participant_core(text,uuid,text) from public,anon,authenticated;

-- ===== 4 =====
create or replace function public.committee_login(p_login_code text,p_pin text)
returns jsonb
language plpgsql security definer set search_path=public,extensions
as $$
declare v_committee public.committees; v_token text; v_role text;
begin
  select * into v_committee from public.committees where active=true and
    (lower(login_code)=lower(trim(p_login_code)) or lower(member_login_code)=lower(trim(p_login_code))) limit 1;

  if v_committee.id is not null and v_committee.locked_until is not null and v_committee.locked_until>now() then
    insert into public.audit_log(actor_id,action,entity_type,entity_id,details)
      values(null,'login_blocked','committee',v_committee.id::text,
        jsonb_build_object('login_code',upper(trim(p_login_code)),'locked_until',v_committee.locked_until));
    raise exception 'الحساب مقفل مؤقتاً بسبب محاولات دخول فاشلة متكررة. حاول لاحقاً بعد دقائق قليلة.';
  end if;

  if v_committee.id is not null and lower(v_committee.login_code)=lower(trim(p_login_code))
    and v_committee.pin_hash is not null and crypt(p_pin,v_committee.pin_hash)=v_committee.pin_hash then
    v_role='chairman';
  elsif v_committee.id is not null and v_committee.member_login_code is not null
    and lower(v_committee.member_login_code)=lower(trim(p_login_code))
    and v_committee.member_pin_hash is not null and crypt(p_pin,v_committee.member_pin_hash)=v_committee.member_pin_hash then
    v_role='member';
  else
    if v_committee.id is not null then
      update public.committees set
        failed_login_count=failed_login_count+1,
        locked_until=case when failed_login_count+1>=public.login_lockout_threshold()
          then now()+public.login_lockout_duration() else locked_until end
      where id=v_committee.id;
      insert into public.audit_log(actor_id,action,entity_type,entity_id,details)
        values(null,'login_failed','committee',v_committee.id::text,
          jsonb_build_object('login_code',upper(trim(p_login_code))));
    end if;
    raise exception 'رمز اللجنة أو PIN غير صحيح';
  end if;

  update public.committees set failed_login_count=0,locked_until=null where id=v_committee.id;
  delete from public.committee_login_sessions where expires_at<=now();
  -- جديد: جهاز واحد لكل رمز — الدخول الجديد بيلغي جلسة نفس اللجنة ونفس الدور (رئيس ما بيطلّع عضو).
  delete from public.committee_login_sessions where committee_id=v_committee.id and examiner_role=v_role;
  v_token=encode(gen_random_bytes(32),'hex');
  insert into public.committee_login_sessions(committee_id,token_hash,expires_at,examiner_role)
    values(v_committee.id,encode(digest(v_token,'sha256'),'hex'),now()+interval '16 hours',v_role);
  insert into public.audit_log(actor_id,action,entity_type,entity_id,details)
    values(null,'login_success','committee',v_committee.id::text,jsonb_build_object('login_code',upper(trim(p_login_code)),'role',v_role));
  return jsonb_build_object('token',v_token,'committee',jsonb_build_object(
    'id',v_committee.id,'name',v_committee.name,'chairmanName',v_committee.chairman_name,'memberName',v_committee.member_name,
    'responsibleGender',v_committee.responsible_gender,'levelNames',v_committee.level_names,'levels',v_committee.levels,
    'active',v_committee.active,'can_edit_final',(public.has_permission(v_committee.permissions,'committee_can_edit_final') and v_role='chairman'),
    'can_self_draw',public.has_permission(v_committee.permissions,'can_self_draw'),
    'show_score',public.has_permission(v_committee.permissions,'show_score'),
    'show_stats_summary',public.has_permission(v_committee.permissions,'show_stats_summary'),'examiner_role',v_role));
end $$;
grant execute on function public.committee_login(text,text) to anon,authenticated;

-- ===== 5 =====
create or replace function public.staff_reopen_exam_session(p_participant_id text,p_token text default null)
returns public.exam_sessions language plpgsql security definer set search_path=public,extensions
as $$
declare v_role text; v_admin public.sub_admins; v_participant jsonb; v_session public.exam_sessions; v_assessment jsonb; v_actor text;
begin
  select item into v_participant from jsonb_array_elements(
    coalesce((select payload->'participants' from public.competition_state where id=1),'[]'::jsonb)) item
    where item->>'id'=p_participant_id limit 1;
  if p_token is not null then
    v_admin=public.sub_admin_from_token(p_token);
    if v_admin.id is null then raise exception 'انتهت الجلسة'; end if;
    if v_participant is null or coalesce(v_participant->>'gender','')<>v_admin.gender then
      raise exception 'هذا المتسابق خارج صلاحية هذا الحساب';
    end if;
    v_actor='sub_admin:'||v_admin.id::text;
  else
    v_role=public.current_user_role();
    if v_role is distinct from 'admin' and v_role is distinct from 'supervisor' then
      raise exception 'هذه العملية للإدارة فقط';
    end if;
    v_actor=v_role;
  end if;
  if coalesce(v_participant->>'withdrawn','false')='true' then raise exception 'هذا المتسابق منسحب — ألغِ الانسحاب أولًا'; end if;
  select * into v_session from public.exam_sessions where participant_id=p_participant_id for update;
  if v_session.id is null then raise exception 'لا يوجد اختبار إلكتروني لهذا المتسابق'; end if;
  if v_session.status<>'final' then raise exception 'هذا الاختبار غير معتمد أصلًا ويمكن للجنة استكماله'; end if;
  v_assessment=coalesce(v_session.assessment,'{}'::jsonb)-'result'-'finalizedAt';
  v_assessment=v_assessment||jsonb_build_object('status','draft','updatedAt',to_jsonb(now()),
    'revisions',coalesce(v_assessment->'revisions','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
      'type','reopened-by-staff','oldScore',v_session.score,'at',now(),'by',v_actor)));
  update public.exam_sessions set status='in_progress',score=null,finalized_at=null,assessment=v_assessment,updated_at=now()
    where id=v_session.id returning * into v_session;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,details)
    values(auth.uid(),'reopen_exam_session','participant',p_participant_id,
      jsonb_build_object('participant_name',v_participant->>'name','old_score',(v_assessment->'revisions'->-1->>'oldScore'),'actor',v_actor,'committee_id',v_session.committee_id));
  perform public.record_participant_edit_notification(v_session.committee_id,p_participant_id,v_participant->>'name');
  return v_session;
end $$;
revoke execute on function public.staff_reopen_exam_session(text,text) from public,anon;
grant execute on function public.staff_reopen_exam_session(text,text) to anon,authenticated;
