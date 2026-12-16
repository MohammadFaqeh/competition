
// طابور حفظ المسودة مع إعادة إرسال تلقائية: لو انقطع النت يضل آخر رصد محفوظ بالذاكرة (وبالجهاز عبر saveState)
// ويُعاد إرساله لحاله لما يرجع النت (حدث online + محاولة كل 5 ثوانٍ). أخطاء السيرفر الصريحة (جلسة ألغتها الإدارة…)
// ما بتنعاد، بتروح للـ onError مع fatal=true. الحالة بتنبث بحدث exam-save-status لمؤشر «محفوظ / غير محفوظ».
// جلسة اللجنة انتهت (غالبًا لأن نفس الرمز دخل من جهاز ثاني — جهاز واحد لكل رمز): نبلّغ الواجهة مرة وحدة.
let committeeSessionEndedNotified=false;
function notifyCommitteeSessionEnded(){if(committeeSessionEndedNotified)return;committeeSessionEndedNotified=true;try{window.dispatchEvent(new CustomEvent("committee-session-ended"))}catch{}}
function createRetryingSaveQueue(send){
  let timer=null,pending=null,retryTimer=null,inFlight=false;
  const emit=state=>{try{window.dispatchEvent(new CustomEvent("exam-save-status",{detail:{state}}))}catch{}};
  const isNetwork=error=>!error?.code&&!error?.serverMessage;
  async function flush(){
    if(!pending||inFlight)return;
    const job=pending;inFlight=true;emit("saving");
    try{await send(job.sessionId,job.snapshot);if(pending===job){pending=null;stopRetry()}emit(pending?"pending":"saved")}
    catch(error){
      if(error?.network){emit("offline");startRetry()}
      else{if(pending===job)pending=null;stopRetry();emit("error");error.fatal=true;(job.onError||console.error)(error)}
    }finally{inFlight=false;if(pending&&pending!==job&&!retryTimer)flush()}
  }
  function startRetry(){if(!retryTimer)retryTimer=setInterval(()=>{if(navigator.onLine!==false)flush()},5000)}
  function stopRetry(){if(retryTimer)clearInterval(retryTimer);retryTimer=null}
  if(typeof window.addEventListener==="function")window.addEventListener("online",()=>{if(pending)flush()});
  return {
    queue(sessionId,assessment,onError){clearTimeout(timer);pending={sessionId,snapshot:JSON.parse(JSON.stringify(assessment)),onError};emit("pending");timer=setTimeout(flush,300)},
    cancel(){clearTimeout(timer);timer=null;pending=null;stopRetry()},
    hasPending(){return Boolean(pending)},
    flushNow(){clearTimeout(timer);return flush()}
  };
}
"use strict";

window.CloudCompetition=(()=>{
  const TOKEN_KEY="competition.committeeToken";
  const SUB_ADMIN_TOKEN_KEY="competition.subAdminToken";
  let client=null,context=null,saveTimer=null,sessionSaveTimer=null,lastAccessRefresh=0,committeeRequest=null;
  let subAdminSaveTimer=null,subAdminKnownIds=new Set();
  let supervisorSaveTimer=null;
  let saveGeneration=0,supervisorSaveGeneration=0,subAdminSaveGeneration=0;
  const config=()=>window.SUPABASE_CONFIG||{};
  const enabled=()=>Boolean(config().url&&config().anonKey&&window.supabase?.createClient);
  const rpcError=error=>{const e=new Error(error?.code?error.message:"تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت وحاول مجددًا");if(!error?.code)e.network=true;else if(/انتهت جلسة اللجنة/.test(error.message||""))notifyCommitteeSessionEnded();return e};
  // timeoutSignal يضمن سقفاً زمنياً لكل محاولة حفظ، وwithRetry يعيد المحاولة صامتاً مرتين قبل
  // إظهار خطأ للمستخدم — بشرط ألا يكون قد صدر طلب حفظ أحدث بالأثناء (isStale)، منعاً لكتابة بيانات أقدم فوق أحدث.
  function timeoutSignal(ms){const controller=new AbortController();setTimeout(()=>controller.abort(),ms);return controller.signal}
  async function withRetry(fn,isStale){
    const delays=[2000,4000];
    for(let attempt=0;;attempt++){
      try{return await fn()}
      catch(error){if(isStale()||attempt>=delays.length)throw error;await new Promise(resolve=>setTimeout(resolve,delays[attempt]))}
    }
  }

  async function init(){
    if(!enabled())return {enabled:false};
    client=window.supabase.createClient(config().url,config().anonKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
    const {data:{session}}=await client.auth.getSession();
    if(session)context=await loadAdminContext(session.user);
    else if(localStorage.getItem(TOKEN_KEY)){
      try{context=await resumeCommittee(localStorage.getItem(TOKEN_KEY))}catch{localStorage.removeItem(TOKEN_KEY)}
    }else if(localStorage.getItem(SUB_ADMIN_TOKEN_KEY)){
      try{context=await resumeSubAdmin(localStorage.getItem(SUB_ADMIN_TOKEN_KEY))}catch{localStorage.removeItem(SUB_ADMIN_TOKEN_KEY)}
    }
    return {enabled:true,context};
  }

  // الإداري ومشرف المسابقة كلاهما حساب Supabase Auth حقيقي يدخل بنفس نموذج البريد/كلمة السر — الدور محفوظ بـprofiles.role.
  async function loadAdminContext(user){
    // can_edit_final/can_delete_data/can_transfer_participant تُشتَق الآن من عمود permissions
    // الموسَّع (راجع granular-permissions-core.sql) بدل الأعمدة القديمة مباشرة — نفس أسماء
    // الحقول المسطَّحة بالضبط بكائن profile المُرجَع، بلا أي تغيير على أي مستهلك بـapp.js.
    const {data:row,error}=await client.from("profiles").select("id,role,display_name,permissions").eq("id",user.id).single();
    if(error||!["admin","supervisor"].includes(row?.role))throw new Error("الحساب موجود لكن ملف الصلاحية غير مُعدّ");
    const profile={id:row.id,role:row.role,display_name:row.display_name,
      can_edit_final:row.permissions?.can_edit_final??false,
      can_delete_data:row.permissions?.can_delete_data??false,
      can_transfer_participant:row.permissions?.can_transfer_participant??false};
    return context={kind:profile.role,user,profile,committee:null};
  }
  // اسم حساب المدير الظاهر (ترحيب، شارة الحساب، سجلات التدقيق القادمة). التحديث عبر سياسة RLS القائمة profiles_admin_write
  // (المدير فقط، schema.sql) — لا صلاحية جديدة؛ المشرف يُرفض من الخادم أصلاً، والواجهة لا تعرض الخيار إلا للمدير.
  async function updateMyDisplayName(name){
    const clean=String(name||"").replace(/\s+/g," ").trim();
    if(clean.length<2||clean.length>60)throw new Error("الاسم يجب أن يكون بين 2 و60 حرفاً");
    if(context?.kind!=="admin"||!context.profile?.id)throw new Error("تعديل الاسم متاح لحساب الإدارة فقط");
    const {data,error}=await client.from("profiles").update({display_name:clean}).eq("id",context.profile.id).select("display_name").single();
    if(error)throw rpcError(error);
    context.profile.display_name=data.display_name;
    return data.display_name;
  }
  async function signInAdmin(email,password){const {data,error}=await client.auth.signInWithPassword({email,password});if(error)throw new Error("بيانات الدخول غير صحيحة");return loadAdminContext(data.user)}
  // "نسيت كلمة السر" لكل الحسابات: تدفق ذاتي عبر Edge Function واحدة (password-reset، صلاحية service_role) — ترسل رمزاً للإداري وتحدّث كلمة السر/الـPIN بعد التحقق.
  async function requestLoginRecoveryCode(identifier){const {data,error}=await client.functions.invoke("password-reset",{body:{action:"request",identifier}});if(error)throw rpcError(error);if(data?.ok===false)throw new Error(data.error||"تعذر إرسال الرمز");return data}
  async function confirmLoginRecovery(identifier,code,newValue){const {data,error}=await client.functions.invoke("password-reset",{body:{action:"reset",identifier,code,newValue}});if(error)throw rpcError(error);if(data?.ok===false)throw new Error(data.error||"تعذر التحديث");return data}
  async function signInCommittee(code,pin){const {data,error}=await client.rpc("committee_login",{p_login_code:code,p_pin:pin});if(error)throw rpcError(error);localStorage.setItem(TOKEN_KEY,data.token);return context={kind:"committee",token:data.token,committee:data.committee,profile:{role:"committee",display_name:data.committee.name}}}
  async function resumeCommittee(token){const {data,error}=await client.rpc("committee_resume",{p_token:token});if(error)throw rpcError(error);return context={kind:"committee",token,committee:data,profile:{role:"committee",display_name:data.name}}}
  async function refreshCommitteeAccess(force=false){if(context?.kind!=="committee")return null;if(!force&&Date.now()-lastAccessRefresh<15000)return context.committee;const resumed=await resumeCommittee(context.token);lastAccessRefresh=Date.now();return resumed.committee}
  async function signInSubAdmin(code,pin){const {data,error}=await client.rpc("sub_admin_login",{p_login_code:code,p_pin:pin});if(error)throw rpcError(error);localStorage.setItem(SUB_ADMIN_TOKEN_KEY,data.token);return context={kind:"subAdmin",token:data.token,subAdmin:data.admin,profile:{role:"subAdmin",display_name:data.admin.name}}}
  async function resumeSubAdmin(token){const {data,error}=await client.rpc("sub_admin_resume",{p_token:token});if(error)throw rpcError(error);return context={kind:"subAdmin",token,subAdmin:data,profile:{role:"subAdmin",display_name:data.name}}}
  async function signOut(){if(context?.kind==="committee"){await client.rpc("committee_logout",{p_token:context.token});localStorage.removeItem(TOKEN_KEY)}else if(context?.kind==="subAdmin"){await client.rpc("sub_admin_logout",{p_token:context.token});localStorage.removeItem(SUB_ADMIN_TOKEN_KEY)}else await client.auth.signOut();context=null}

  async function loadCompetitionState(){if(context?.kind==="committee"){const {data,error}=await client.rpc("committee_load_state",{p_token:context.token});if(error)throw rpcError(error);return {payload:data}}if(context?.kind==="subAdmin"){const {data,error}=await client.rpc("sub_admin_load_state",{p_token:context.token});if(error)throw rpcError(error);return {payload:data}}if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_load_state");if(error)throw rpcError(error);return {payload:data}}const {data,error}=await client.from("competition_state").select("payload,updated_at").eq("id",1).single();if(error)throw error;return data}
  // فحص خفيف (توقيت فقط) قبل أي تنزيل كامل — يفشل بصمت (يرجع null) لو الدالة غير مطبَّقة بعد.
  // موعد الاختبار لعدّاد شاشة الدخول — يُطلب قبل أي تسجيل دخول، فبطلب REST مباشر بالمفتاح العام (anon) بدل client
  // (لا يُنشئ جلسة ولا يلمس المصادقة). الدالة ترجع التاريخ فقط أو null (supabase/exam-countdown-public.sql).
  // أي فشل (دالة غير مُشغَّلة بعد، لا إنترنت) = null بصمت، فيبقى العدّاد مخفياً.
  async function getPublicExamCountdown(){
    if(!enabled())return null;
    try{
      const response=await fetch(`${config().url}/rest/v1/rpc/public_exam_countdown`,{method:"POST",headers:{apikey:config().anonKey,Authorization:`Bearer ${config().anonKey}`,"Content-Type":"application/json"},body:"{}",signal:timeoutSignal(8000)});
      if(!response.ok)return null;
      const data=await response.json();
      return data&&typeof data.date==="string"?{date:data.date}:null;
    }catch{return null}
  }
  async function getStateVersion(){try{const {data,error}=await client.rpc("competition_state_version");if(error)return null;return data}catch{return null}}
  let adminKnownParticipants=new Map(),adminKnownDraws=new Map();
  function markAdminKnownIds(participants,draws){adminKnownParticipants=new Map((participants||[]).map(p=>[p.id,JSON.stringify(p)]));adminKnownDraws=new Map((draws||[]).map(d=>[d.id,JSON.stringify(d)]))}
  // يدمج بدل الاستبدال الأعمى: أي id غائب عن الدفعة وغير مُدرَج بالمحذوفين يبقى كما هو بالسحابة
  // (admin_save_state مصمَّمة هيك) — فلا داعي نرسل كل القائمة، فقط من تغيّر فعلياً منذ آخر مزامنة.
  async function saveCompetitionState(payload){
    const incomingParticipants=payload.participants||[],incomingDraws=payload.draws||[];
    const currentParticipantIds=new Set(incomingParticipants.map(p=>p.id));
    const currentDrawIds=new Set(incomingDraws.map(d=>d.id));
    const deletedParticipantIds=[...adminKnownParticipants.keys()].filter(id=>!currentParticipantIds.has(id));
    const deletedDrawIds=[...adminKnownDraws.keys()].filter(id=>!currentDrawIds.has(id));
    const changedParticipants=incomingParticipants.filter(p=>adminKnownParticipants.get(p.id)!==JSON.stringify(p));
    const changedDraws=incomingDraws.filter(d=>adminKnownDraws.get(d.id)!==JSON.stringify(d));
    const {error}=await client.rpc("admin_save_state",{p_config:payload.config,p_participants:changedParticipants,p_draws:changedDraws,p_deleted_participant_ids:deletedParticipantIds,p_deleted_draw_ids:deletedDrawIds}).abortSignal(timeoutSignal(20000));
    if(error)throw rpcError(error);
    markAdminKnownIds(incomingParticipants,incomingDraws);
  }
  // استعادة نسخة احتياطية كبيرة على دفعات: إرسال كل المتسابقين والسحوبات بطلب واحد يتجاوز المهلة
  // ويفشل بصمت (تظهر البيانات محلياً والسحابة فارغة). admin_save_state نفسها تدمج حسب id (ما لم يصل
  // ولم يُدرَج بالمحذوفين يبقى كما هو)، فنرسل كل دفعة كاستدعاء مستقل بقوائم حذف فارغة — إعادة
  // التشغيل بعد توقف آمنة بلا تكرار. لا تمس diwan_state إطلاقاً. بعد الانتهاء نعيد التحميل ونتحقق.
  async function restoreCompetitionStateInBatches(payload,onProgress,batchSize=40){
    if(context?.kind!=="admin")throw new Error("استعادة النسخة السحابية للمدير فقط");
    clearTimeout(saveTimer);++saveGeneration; // إلغاء أي حفظ تلقائي معلّق حتى لا يتداخل مع الاستعادة
    const participants=payload.participants||[],draws=payload.draws||[],batches=[];
    for(let i=0;i<participants.length;i+=batchSize)batches.push({kind:"participants",items:participants.slice(i,i+batchSize),done:Math.min(i+batchSize,participants.length),total:participants.length});
    for(let i=0;i<draws.length;i+=batchSize)batches.push({kind:"draws",items:draws.slice(i,i+batchSize),done:Math.min(i+batchSize,draws.length),total:draws.length});
    if(!batches.length)batches.push({kind:"participants",items:[],done:0,total:0});
    for(const [index,batch] of batches.entries()){
      try{await withRetry(async()=>{const {error}=await client.rpc("admin_save_state",{p_config:payload.config,p_participants:batch.kind==="participants"?batch.items:[],p_draws:batch.kind==="draws"?batch.items:[],p_deleted_participant_ids:[],p_deleted_draw_ids:[]}).abortSignal(timeoutSignal(30000));if(error)throw rpcError(error)},()=>false)}
      catch(error){throw new Error(`فشلت الدفعة ${index+1} من ${batches.length} (${batch.kind==="participants"?"المتسابقين":"السحوبات"}): ${error.message}`)}
      onProgress?.({...batch,batchIndex:index+1,batchCount:batches.length});
    }
    const remote=await loadCompetitionState();
    const remoteParticipantIds=new Set((remote.payload?.participants||[]).map(p=>p.id)),remoteDrawIds=new Set((remote.payload?.draws||[]).map(d=>d.id));
    const missingParticipants=participants.filter(p=>!remoteParticipantIds.has(p.id)).length,missingDraws=draws.filter(d=>!remoteDrawIds.has(d.id)).length;
    if(missingParticipants||missingDraws)throw new Error(`اكتملت الدفعات لكن التحقق فشل: ${missingParticipants} متسابق و${missingDraws} سحب غير موجودين بالسحابة`);
    markAdminKnownIds(remote.payload?.participants,remote.payload?.draws);
    return remote;
  }
  function queueStateSave(payload,onError,onSuccess){if(context?.kind!=="admin")return;clearTimeout(saveTimer);const snapshot=JSON.parse(JSON.stringify(payload));const myGeneration=++saveGeneration;saveTimer=setTimeout(()=>withRetry(()=>saveCompetitionState(snapshot),()=>myGeneration!==saveGeneration).then(()=>{if(myGeneration===saveGeneration)onSuccess?.()}).catch(error=>{if(myGeneration===saveGeneration)(onError||console.error)(error)}),450)}

  let supervisorKnownParticipants=new Map(),supervisorKnownDraws=new Map();
  function markSupervisorKnownIds(participants,draws){supervisorKnownParticipants=new Map((participants||[]).map(p=>[p.id,JSON.stringify(p)]));supervisorKnownDraws=new Map((draws||[]).map(d=>[d.id,JSON.stringify(d)]))}
  async function saveSupervisorState(payload){
    const incomingParticipants=payload.participants||[],incomingDraws=payload.draws||[];
    const currentParticipantIds=new Set(incomingParticipants.map(p=>p.id));
    const currentDrawIds=new Set(incomingDraws.map(d=>d.id));
    const deletedParticipantIds=[...supervisorKnownParticipants.keys()].filter(id=>!currentParticipantIds.has(id));
    const deletedDrawIds=[...supervisorKnownDraws.keys()].filter(id=>!currentDrawIds.has(id));
    const changedParticipants=incomingParticipants.filter(p=>supervisorKnownParticipants.get(p.id)!==JSON.stringify(p));
    const changedDraws=incomingDraws.filter(d=>supervisorKnownDraws.get(d.id)!==JSON.stringify(d));
    const {error}=await client.rpc("supervisor_save_state",{p_participants:changedParticipants,p_draws:changedDraws,p_deleted_participant_ids:deletedParticipantIds,p_deleted_draw_ids:deletedDrawIds}).abortSignal(timeoutSignal(20000));
    if(error)throw rpcError(error);
    markSupervisorKnownIds(incomingParticipants,incomingDraws);
  }
  function queueSupervisorSave(payload,onError,onSuccess){if(context?.kind!=="supervisor")return;clearTimeout(supervisorSaveTimer);const snapshot=JSON.parse(JSON.stringify(payload));const myGeneration=++supervisorSaveGeneration;supervisorSaveTimer=setTimeout(()=>withRetry(()=>saveSupervisorState(snapshot),()=>myGeneration!==supervisorSaveGeneration).then(()=>{if(myGeneration===supervisorSaveGeneration)onSuccess?.()}).catch(error=>{if(myGeneration===supervisorSaveGeneration)(onError||console.error)(error)}),450)}

  // القراءة يشترك فيها admin وsupervisor عبر نفس RLS الموسّعة، فلا حاجة لتفرّع هنا.
  // can_edit_final/can_self_draw/show_score/show_stats_summary تُشتَق الآن من عمود permissions
  // الموسَّع (راجع granular-permissions-core.sql؛ committee_can_edit_final بالكيس يُعرَض هنا
  // باسم can_edit_final كما كان دائماً، بلا أي تغيير على أي مستهلك بـapp.js). permissions عمود
  // جديد قد لا يكون مُطبَّقاً بعد — لو فشل السطر الأول بسببه، نتراجع للقائمة القديمة بالأعمدة الأصلية.
  // «القسم» لكل حساب (supabase/account-sections.sql): يُقرأ باستعلام مستقل خفيف كي لا تتعطل القوائم قبل تشغيل الملف
  // (العمود غير موجود ⇒ تُعامل كل الحسابات «الاثنين» كما كانت).
  async function attachSections(table,rows){if(!Array.isArray(rows)||!rows.length)return rows;try{const {data,error}=await client.from(table).select("id,sections").in("id",rows.map(r=>r.id));if(error)return rows.map(r=>({...r,sections:"both"}));const map=new Map((data||[]).map(r=>[r.id,r.sections||"both"]));return rows.map(r=>({...r,sections:map.get(r.id)||"both"}))}catch{return rows.map(r=>({...r,sections:"both"}))}}
  async function accountSections(){if(!context||context.kind==="admin")return "both";try{const {data,error}=await client.rpc("account_sections",{p_kind:context.kind,p_token:context.token||null});if(error)return "both";return ["annual","diwan"].includes(data)?data:"both"}catch{return "both"}}
  async function setAccountSections(kind,id,sections){const {error}=await client.rpc("admin_set_account_sections",{p_kind:kind,p_id:id,p_sections:sections});if(error)throw rpcError(error)}
  async function listCommittees(){if(committeeRequest)return committeeRequest;committeeRequest=(async()=>{const {data,error}=await client.from("committees").select("id,name,chairman_name,member_name,responsible_gender,level_names,levels,extra_participant_ids,active,login_code,member_login_code,permissions,created_at").order("created_at");if(!error)return attachSections("committees",data.map(committee=>({...committee,can_edit_final:committee.permissions?.committee_can_edit_final??false,can_self_draw:committee.permissions?.can_self_draw??false,show_score:committee.permissions?.show_score??false,show_stats_summary:committee.permissions?.show_stats_summary??false})));const fallback=await client.from("committees").select("id,name,chairman_name,member_name,responsible_gender,level_names,levels,extra_participant_ids,active,login_code,member_login_code,can_edit_final,can_self_draw,show_score,created_at").order("created_at");if(fallback.error)throw fallback.error;return attachSections("committees",fallback.data)})();try{return await committeeRequest}finally{committeeRequest=null}}
  async function saveCommittee(values){if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_save_committee",{p_id:values.id||null,p_name:values.name,p_chairman_name:values.chairmanName,p_chairman_code:values.code,p_chairman_pin:values.pin||"",p_member_name:values.memberName||null,p_member_code:values.memberCode,p_member_pin:values.memberPin||"",p_responsible_gender:values.responsibleGender,p_level_names:values.levelNames,p_active:values.active!==false});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_save_committee_v3",{p_id:values.id||null,p_name:values.name,p_chairman_name:values.chairmanName,p_chairman_code:values.code,p_chairman_pin:values.pin||"",p_member_name:values.memberName||null,p_member_code:values.memberCode,p_member_pin:values.memberPin||"",p_responsible_gender:values.responsibleGender,p_level_names:values.levelNames,p_active:values.active!==false});if(error)throw rpcError(error);return data}
  async function assignParticipantToCommittee(committeeId,participantId,assign=true){if(context?.kind==="subAdmin"){const {data,error}=await client.rpc("sub_admin_assign_participant_to_committee",{p_token:context.token,p_committee_id:committeeId,p_participant_id:participantId,p_assign:assign});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_assign_participant_to_committee",{p_committee_id:committeeId,p_participant_id:participantId,p_assign:assign});if(error)throw rpcError(error);return data}
  async function transferParticipant(participantId,committeeId){if(context?.kind==="subAdmin"){const {data,error}=await client.rpc("sub_admin_transfer_participant",{p_token:context.token,p_participant_id:participantId,p_committee_id:committeeId});if(error)throw rpcError(error);return data}if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_transfer_participant",{p_participant_id:participantId,p_committee_id:committeeId});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_transfer_participant",{p_participant_id:participantId,p_committee_id:committeeId});if(error)throw rpcError(error);return data}
  async function setCommitteeActive(id,active){if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_set_committee_active",{p_committee_id:id,p_active:active});if(error)throw rpcError(error);return data}const {data,error}=await client.from("committees").update({active}).eq("id",id).select().single();if(error)throw error;return data}
  async function deleteCommittee(id,purgeHistory=false){const {data,error}=await client.rpc("admin_delete_committee",{p_committee_id:id,p_purge_history:purgeHistory});if(error)throw rpcError(error);return data}
  async function setCommitteeFinalEdit(id,enabled){if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_set_committee_final_edit",{p_committee_id:id,p_enabled:Boolean(enabled)});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_set_committee_final_edit",{p_committee_id:id,p_enabled:Boolean(enabled)});if(error)throw rpcError(error);return data}
  async function setCommitteeSelfDraw(id,enabled){const {data,error}=await client.rpc("admin_set_committee_self_draw",{p_committee_id:id,p_enabled:Boolean(enabled)});if(error)throw rpcError(error);return data}
  async function setCommitteeShowScore(id,enabled){if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_set_committee_show_score",{p_committee_id:id,p_enabled:Boolean(enabled)});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_set_committee_show_score",{p_committee_id:id,p_enabled:Boolean(enabled)});if(error)throw rpcError(error);return data}
  async function setCommitteeShowStatsSummary(id,enabled){if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_set_committee_show_stats_summary",{p_committee_id:id,p_enabled:Boolean(enabled)});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_set_committee_show_stats_summary",{p_committee_id:id,p_enabled:Boolean(enabled)});if(error)throw rpcError(error);return data}
  async function deleteParticipantSession(participantId){if(context?.kind==="supervisor"){const {error}=await client.rpc("supervisor_delete_participant_session",{p_participant_id:participantId});if(error)throw rpcError(error);return}if(context?.kind==="subAdmin"){const {error}=await client.rpc("sub_admin_delete_participant_session",{p_token:context.token,p_participant_id:participantId});if(error)throw rpcError(error);return}if(context?.kind!=="admin")return;const {error}=await client.rpc("admin_delete_participant_session",{p_participant_id:participantId});if(error)throw rpcError(error)}
  async function listSessions(){if(context?.kind==="committee"){const {data,error}=await client.rpc("committee_list_sessions",{p_token:context.token});if(error)throw rpcError(error);return data}if(context?.kind==="subAdmin"){const {data,error}=await client.rpc("sub_admin_list_sessions",{p_token:context.token});if(error)throw rpcError(error);return data}const {data,error}=await client.from("exam_sessions").select("*").order("updated_at",{ascending:false});if(error)throw error;return data}
  // خفيفة عن listSessions: تجلب فقط الجلسات المعتمدة نهائياً (final)، كل ما يحتاجه mergeFinalSessionsIntoState — بلا سحب الجلسات الجارية المتغيّرة باستمرار.
  async function listFinalSessions(){const {data,error}=await client.from("exam_sessions").select("*").eq("status","final").order("updated_at",{ascending:false});if(error)throw error;return data}
  // خفيفة عن listSessions: تجلب فقط الجلسات الجارية (in_progress) — تستخدمها المراقبة الحية (كل 4 ثوانٍ) بلا سحب أرشيف الجلسات المعتمدة.
  async function listActiveSessions(){if(context?.kind==="subAdmin"){const {data,error}=await client.rpc("sub_admin_list_sessions",{p_token:context.token});if(error)throw rpcError(error);return (data||[]).filter(s=>s.status==="in_progress")}const {data,error}=await client.from("exam_sessions").select("*").eq("status","in_progress").order("updated_at",{ascending:false});if(error)throw error;return data}
  // نافذة زمنية متجددة (لا كل الجلسات منذ أول يوم): جلسة اعتُمدت قبل أكثر من sinceIso لن تتغيّر
  // إلا بإعادة فتحها (حينها finalized_at تصير جديدة وتدخل النافذة من جديد) — فلا داعي لسحبها كل نبضة.
  async function listRecentFinalSessions(sinceIso){const {data,error}=await client.from("exam_sessions").select("*").eq("status","final").gte("finalized_at",sinceIso).order("updated_at",{ascending:false});if(error)throw error;return data}
  // نسخة "حية فقط" من listSessions: تجلب الجلسات الجارية + المعتمدة خلال sinceIso فقط، لا كامل
  // تاريخ اللجنة — لو الدالة الخفيفة غير مُطبَّقة بعد، نتراجع فورًا لـlistSessions الكاملة بلا انقطاع.
  async function listLiveCommitteeSessions(sinceIso){
    try{
      if(context?.kind==="committee"){const {data,error}=await client.rpc("committee_list_live_sessions",{p_token:context.token,p_since:sinceIso});if(error)throw error;return data}
      if(context?.kind==="subAdmin"){const {data,error}=await client.rpc("sub_admin_list_live_sessions",{p_token:context.token,p_since:sinceIso});if(error)throw error;return data}
    }catch(error){console.warn("[examTrace] listLiveCommitteeSessions: الدالة الخفيفة غير متاحة بعد (طبّق supabase/exam-sessions-tiered-realtime.sql)، رجوع للجلب الكامل مؤقتًا",error?.message)}
    return listSessions();
  }
  // جلسة واحدة بعينها بدل قائمة اللجنة الكاملة — لمزامنة موضع الرئيس أثناء رصد العضو (كل 1.5
  // ثانية). لو الدالة الخفيفة غير مُطبَّقة بعد أو الجلسة غير موجودة، نتراجع للبحث بالقائمة الكاملة.
  async function getCommitteeSession(sessionId){
    if(context?.kind==="committee"){
      try{
        const {data,error}=await client.rpc("committee_get_session",{p_token:context.token,p_session_id:sessionId});
        if(error)throw error;
        if(data)return data;
      }catch(error){console.warn("[examTrace] getCommitteeSession: الدالة الخفيفة غير متاحة بعد (طبّق supabase/exam-sessions-tiered-realtime.sql)، رجوع للجلب الكامل مؤقتًا",error?.message)}
    }
    const sessions=await listSessions();
    return sessions.find(item=>item.id===sessionId)||null;
  }
  async function listCommitteeNotifications(){if(context?.kind!=="committee")return [];const {data,error}=await client.rpc("committee_list_notifications",{p_token:context.token});if(error)throw rpcError(error);return data||[]}
  async function lookupChangeTimes(participantIds){if(context?.kind!=="committee"||!participantIds?.length)return [];const {data,error}=await client.rpc("committee_lookup_change_times",{p_token:context.token,p_participant_ids:participantIds});if(error)throw rpcError(error);return data||[]}
  async function reportCommitteeIssue(participantId,message){if(context?.kind!=="committee")return;const {error}=await client.rpc("committee_report_issue",{p_token:context.token,p_participant_id:participantId,p_message:message});if(error)throw rpcError(error)}
  async function listIssueReports(){if(context?.kind==="subAdmin"){const {data,error}=await client.rpc("sub_admin_list_issue_reports",{p_token:context.token});if(error)throw rpcError(error);return data||[]}if(!["admin","supervisor"].includes(context?.kind))return [];const {data,error}=await client.from("committee_issue_reports").select("*").eq("resolved",false).order("created_at",{ascending:false}).limit(200);if(error)throw error;return data||[]}
  async function resolveIssueReport(id){if(context?.kind==="subAdmin"){const {error}=await client.rpc("sub_admin_resolve_issue_report",{p_token:context.token,p_id:id});if(error)throw rpcError(error);return}if(!["admin","supervisor"].includes(context?.kind))return;const {error}=await client.from("committee_issue_reports").update({resolved:true,resolved_at:new Date().toISOString()}).eq("id",id);if(error)throw error}
  async function claimStudent(participantId,drawId,level){const {data,error}=await client.rpc("committee_claim_student",{p_token:context.token,p_participant_id:participantId,p_draw_id:drawId,p_level:Number(level)});if(error)throw rpcError(error);return data}
  // الإدارة/المشرف/المسؤول الفرعي: إرجاع امتحان معتمد للجنة لتكمّله أو تصحّحه (supabase/round2-gender-round-device-reopen.sql).
  async function reopenExamSession(participantId){const params={p_participant_id:participantId,p_token:context?.kind==="subAdmin"?context.token:null};const {data,error}=await client.rpc("staff_reopen_exam_session",params);if(error){if(/staff_reopen_exam_session/.test(error.message||"")&&/function|find/i.test(error.message||""))throw new Error("ميزة إرجاع الامتحان بحاجة لتحديث السيرفر أولاً (ملف round2-gender-round-device-reopen.sql)");throw rpcError(error)}return data}
  async function cancelCommitteeSession(participantId){const {error}=await client.rpc("committee_cancel_session",{p_token:context.token,p_participant_id:participantId});if(error)throw rpcError(error)}
  async function createCommitteeDraw(participantId,level,parts,draw,changeReason=""){const {data,error}=await client.rpc("committee_create_draw",{p_token:context.token,p_participant_id:participantId,p_level:Number(level),p_parts:parts.map(Number),p_draw:draw,p_change_reason:changeReason||null});if(error)throw rpcError(error);return data}
  async function listCommitteeUsedPositionIds(){const {data,error}=await client.rpc("committee_used_position_ids",{p_token:context.token});if(error)throw rpcError(error);return data||[]}
  // نسخة غنية بالتفصيل (id+level+createdAt) لكل موضع استُخدم عالمياً، لازمة للسحب الذاتي للجنة
  // (committee_load_state مقيَّدة بمتسابقيها فقط). لو الدالة غير مُطبَّقة بعد، نتراجع لقائمة المعرّفات المسطّحة القديمة.
  async function listCommitteeUsedPositionsDetailed(){
    try{
      const {data,error}=await client.rpc("committee_used_positions_detailed",{p_token:context.token});
      if(error)throw error;
      return data||[];
    }catch(error){
      console.warn("[examTrace] listCommitteeUsedPositionsDetailed: الدالة الخفيفة غير متاحة بعد (طبّق supabase/committee-used-positions-detailed.sql)، رجوع لقائمة المعرّفات المسطّحة",error?.message);
      const ids=await listCommitteeUsedPositionIds();
      return ids.map(id=>({id,level:null,createdAt:null}));
    }
  }
  async function createAdminDraw(draw){const {data,error}=await client.rpc("admin_create_draw",{p_draw:draw});if(error)throw rpcError(error);return data}
  async function createSupervisorDraw(draw){const {data,error}=await client.rpc("supervisor_create_draw",{p_draw:draw});if(error)throw rpcError(error);return data}
  async function replaceCommitteePosition(participantId,drawId,index,position,assessment){const {data,error}=await client.rpc("committee_replace_position",{p_token:context.token,p_participant_id:participantId,p_draw_id:drawId,p_position_index:Number(index),p_position:position,p_assessment:assessment});if(error)throw rpcError(error);return data}
  // التراجع عن آخر تغيير موضع (ضغطة بالخطأ) — رئيس اللجنة فقط؛ الخادم يعيد الموضع السابق من سجل التبديل.
  async function undoCommitteePositionChange(participantId,drawId,index,oldPosition,assessment){const {data,error}=await client.rpc("committee_undo_position_change",{p_token:context.token,p_participant_id:participantId,p_draw_id:drawId,p_position_index:Number(index),p_old_position:oldPosition,p_assessment:assessment});if(error)throw rpcError(error);return data}
  async function saveSession(sessionId,assessment,status="in_progress",score=null){if(context?.committee){assessment.committeeName=context.committee.name;assessment.committee={id:context.committee.id,name:context.committee.name}}const {data,error}=await client.rpc("committee_save_session",{p_token:context.token,p_session_id:sessionId,p_assessment:assessment,p_status:status,p_score:score});if(error)throw rpcError(error);return data}
  const sessionSaveQueue=createRetryingSaveQueue((sessionId,snapshot)=>saveSession(sessionId,snapshot));
  function queueSessionSave(sessionId,assessment,onError){sessionSaveQueue.queue(sessionId,assessment,onError)}
  // يمنع مسودة تلقائية متأخرة (queueSessionSave) من الوصول بعد الاعتماد وإرجاع الجلسة لحالة "قيد الاختبار" بعلامة فارغة — استدعها قبل أي حفظ مباشر.
  function cancelQueuedSessionSave(){sessionSaveQueue.cancel()}
  function hasPendingSessionSave(){return sessionSaveQueue.hasPending()}
  // عمداً بلا تنفيذ: الأفعال تُسجَّل من داخل دوال قاعدة البيانات نفسها (audit_log)، هذا فقط لتوافق نداءات قديمة.
  async function log(){return}
  // تنظيف انتهازي لسجلات النشاط الأقدم من 48 ساعة، يُستدعى بصمت تام عند فتح لوحة الإدارة (فشله لا يوقف شيء).
  async function pruneOldLogs(){try{await client.rpc("prune_old_logs")}catch{}}

  // can_edit_final/can_delete_data تُشتَقان الآن من عمود permissions الموسَّع (راجع
  // granular-permissions-core.sql)، بنفس اسمي الحقلين المسطَّحين كما كانا دائماً. permissions
  // قد لا يكون مُطبَّقاً بعد — لو فشل السطر الأول بسببه، نتراجع للقائمة القديمة بلا هذين الحقلين.
  async function listSubAdmins(){const {data,error}=await client.from("sub_admins").select("id,name,login_code,gender,active,permissions,created_at").order("created_at");if(!error)return attachSections("sub_admins",data.map(admin=>({...admin,can_edit_final:admin.permissions?.can_edit_final??false,can_delete_data:admin.permissions?.can_delete_data??false})));const fallback=await client.from("sub_admins").select("id,name,login_code,gender,active,created_at").order("created_at");if(fallback.error)throw fallback.error;return attachSections("sub_admins",fallback.data)}
  async function setSubAdminPermissions(id,canEditFinal,canDeleteData,canTransferParticipant){const {error}=await client.rpc("admin_set_sub_admin_permissions",{p_id:id,p_can_edit_final:Boolean(canEditFinal),p_can_delete_data:Boolean(canDeleteData),p_can_transfer_participant:Boolean(canTransferParticipant)});if(error)throw rpcError(error)}
  async function saveSubAdmin(values){if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_save_sub_admin",{p_id:values.id||null,p_name:values.name,p_login_code:values.code,p_pin:values.pin||"",p_gender:values.gender,p_active:values.active!==false});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_save_sub_admin",{p_id:values.id||null,p_name:values.name,p_login_code:values.code,p_pin:values.pin||"",p_gender:values.gender,p_active:values.active!==false});if(error)throw rpcError(error);return data}
  async function deleteSubAdmin(id){if(context?.kind==="supervisor"){const {data,error}=await client.rpc("supervisor_delete_sub_admin",{p_id:id});if(error)throw rpcError(error);return data}const {data,error}=await client.rpc("admin_delete_sub_admin",{p_id:id});if(error)throw rpcError(error);return data}
  async function saveSubAdminParticipants(participants,deletedIds=[]){const {data,error}=await client.rpc("sub_admin_save_participants",{p_token:context.token,p_participants:participants,p_deleted_ids:deletedIds}).abortSignal(timeoutSignal(20000));if(error)throw rpcError(error);return data}
  function markSubAdminKnownIds(ids){subAdminKnownIds=new Set(ids)}
  function queueSubAdminParticipantsSave(participants,onError,onSuccess){if(context?.kind!=="subAdmin")return;clearTimeout(subAdminSaveTimer);const snapshot=JSON.parse(JSON.stringify(participants));const myGeneration=++subAdminSaveGeneration;subAdminSaveTimer=setTimeout(()=>{const currentIds=new Set(snapshot.map(p=>p.id)),deletedIds=[...subAdminKnownIds].filter(id=>!currentIds.has(id));withRetry(()=>saveSubAdminParticipants(snapshot,deletedIds),()=>myGeneration!==subAdminSaveGeneration).then(()=>{if(myGeneration===subAdminSaveGeneration){subAdminKnownIds=currentIds;onSuccess?.()}}).catch(error=>{if(myGeneration===subAdminSaveGeneration)(onError||console.error)(error)})},450)}
  async function createSubAdminDraw(draw){const {data,error}=await client.rpc("sub_admin_create_draw",{p_token:context.token,p_draw:draw});if(error)throw rpcError(error);return data}
  async function listActivityLog(limit=200){const {data,error}=await client.from("audit_log").select("id,actor_id,action,entity_type,entity_id,details,created_at").order("created_at",{ascending:false}).limit(limit);if(error)throw error;return data}

  // إدارة الصلاحيات الموسَّعة (راجع granular-permissions-core.sql) — قراءة الكتالوج وحالة كل حساب
  // مباشرة (permissions الخام)، والحفظ عبر دالتي المنح الموحَّدتين (الإداري الرئيسي فقط بالخادم).
  async function listPermissionCatalog(){const {data,error}=await client.from("permission_catalog").select("key,scope,label_ar").order("scope").order("label_ar");if(error)throw rpcError(error);return data}
  async function listSupervisorsWithPermissions(){const {data,error}=await client.from("profiles").select("id,display_name,permissions,created_at").eq("role","supervisor").order("created_at");if(error)throw rpcError(error);return attachSections("profiles",data)}
  async function setStaffPermissions(subjectType,subjectId,patch){const {data,error}=await client.rpc("admin_set_staff_permissions",{p_subject_type:subjectType,p_subject_id:subjectId,p_patch:patch});if(error)throw rpcError(error);return data}
  async function setCommitteePermissions(committeeId,patch){const {data,error}=await client.rpc("admin_set_committee_permissions",{p_committee_id:committeeId,p_patch:patch});if(error)throw rpcError(error);return data}

  return {reopenExamSession,accountSections,setAccountSections,enabled,init,getPublicExamCountdown,signInAdmin,updateMyDisplayName,requestLoginRecoveryCode,confirmLoginRecovery,signInCommittee,signInSubAdmin,resumeSubAdmin,refreshCommitteeAccess,signOut,loadCompetitionState,getStateVersion,saveCompetitionState,restoreCompetitionStateInBatches,queueStateSave,markAdminKnownIds,listCommittees,saveCommittee,assignParticipantToCommittee,transferParticipant,setCommitteeActive,deleteCommittee,setCommitteeFinalEdit,setCommitteeSelfDraw,setCommitteeShowScore,setCommitteeShowStatsSummary,deleteParticipantSession,pruneOldLogs,listSessions,listFinalSessions,listActiveSessions,listRecentFinalSessions,listLiveCommitteeSessions,getCommitteeSession,listCommitteeNotifications,reportCommitteeIssue,listIssueReports,resolveIssueReport,lookupChangeTimes,claimStudent,cancelCommitteeSession,createCommitteeDraw,listCommitteeUsedPositionIds,listCommitteeUsedPositionsDetailed,createAdminDraw,createSupervisorDraw,replaceCommitteePosition,undoCommitteePositionChange,saveSession,queueSessionSave,hasPendingSessionSave,cancelQueuedSessionSave,log,listSubAdmins,saveSubAdmin,deleteSubAdmin,setSubAdminPermissions,saveSubAdminParticipants,queueSubAdminParticipantsSave,markSubAdminKnownIds,createSubAdminDraw,listActivityLog,markSupervisorKnownIds,saveSupervisorState,queueSupervisorSave,listPermissionCatalog,listSupervisorsWithPermissions,setStaffPermissions,setCommitteePermissions,get context(){return context},get client(){return client}};
})();

// "اختبارات ديوان الحفاظ - فرع الكورة": مسار مستقل عن المسابقة السنوية من ناحية بيانات
// المتسابقين/السحوبات فقط (diwan_state، راجع supabase/diwan-al-hifadh-core.sql). اللجان
// مشتركة تماماً مع السنوية — طلب صريح: "نفس اللجان يلي بضيفهم من الإعدادات يقدروا يمتحنوا
// الطرفين". يستعير نفس اتصال Supabase ونفس جلسة تسجيل دخول اللجنة/الإدارة من CloudCompetition
// (window.CloudCompetition.context.token للجنة) بلا أي حساب أو تسجيل دخول ثانٍ إطلاقاً.
window.DiwanCompetition=(()=>{
  let saveTimer=null,saveGeneration=0;
  const client=()=>window.CloudCompetition.client;
  const rpcError=error=>{const e=new Error(error?.code?error.message:"تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت وحاول مجددًا");if(!error?.code)e.network=true;else if(/انتهت جلسة اللجنة/.test(error.message||""))notifyCommitteeSessionEnded();return e};
  const isAdmin=()=>window.CloudCompetition.context?.kind==="admin";
  // مشرف المسابقة/المسؤول الفرعي: نفس عمليات الإدارة عبر دوال diwan_staff_* (راجع supabase/diwan-sub-admin-supervisor-view.sql)،
  // والخادم يحصر المسؤول الفرعي بجنس حسابه. p_token = رمز جلسة المسؤول الفرعي (null للمشرف، يُعرَّف بحساب Auth).
  const isStaff=()=>["subAdmin","supervisor"].includes(window.CloudCompetition.context?.kind);
  const staffToken=()=>window.CloudCompetition.context?.kind==="subAdmin"?window.CloudCompetition.context.token:null;
  const committeeToken=()=>{if(window.CloudCompetition.context?.kind!=="committee")throw new Error("انتهت جلسة اللجنة");return window.CloudCompetition.context.token};
  function timeoutSignal(ms){const controller=new AbortController();setTimeout(()=>controller.abort(),ms);return controller.signal}
  async function withRetry(fn,isStale){
    const delays=[2000,4000];
    for(let attempt=0;;attempt++){
      try{return await fn()}
      catch(error){if(isStale()||attempt>=delays.length)throw error;await new Promise(resolve=>setTimeout(resolve,delays[attempt]))}
    }
  }

  async function loadState(){if(!isAdmin())throw new Error("هذه العملية للمدير فقط");const {data,error}=await client().from("diwan_state").select("payload,updated_at").eq("id",1).single();if(error)throw error;return data}
  // عرض للقراءة فقط لبقية حسابات الإدارة (راجع supabase/diwan-sub-admin-supervisor-view.sql): المشرف يقرأ
  // مباشرة كالإدارة (RLS)، والمسؤول الفرعي عبر رمز جلسته ولا يصله إلا متسابقو جنس حسابه.
  async function loadViewerState(){
    const context=window.CloudCompetition.context;
    if(context?.kind==="subAdmin"){const {data,error}=await client().rpc("diwan_sub_admin_load_state",{p_token:context.token});if(error)throw rpcError(error);return {payload:data}}
    if(context?.kind!=="supervisor")throw new Error("هذه العملية لحسابات الإدارة فقط");
    const {data,error}=await client().from("diwan_state").select("payload,updated_at").eq("id",1).single();if(error)throw error;return data;
  }
  async function listViewerSessions(){
    const context=window.CloudCompetition.context;
    if(context?.kind==="subAdmin"){const {data,error}=await client().rpc("diwan_sub_admin_list_sessions",{p_token:context.token});if(error)throw rpcError(error);return data||[]}
    return listSessions();
  }
  async function getStateVersion(){try{const {data,error}=await client().rpc("diwan_state_version");if(error)return null;return data}catch{return null}}

  let adminKnownParticipants=new Map(),adminKnownDraws=new Map();
  function markAdminKnownIds(participants,draws){adminKnownParticipants=new Map((participants||[]).map(p=>[p.id,JSON.stringify(p)]));adminKnownDraws=new Map((draws||[]).map(d=>[d.id,JSON.stringify(d)]))}
  async function saveState(payload){
    const incomingParticipants=payload.participants||[],incomingDraws=payload.draws||[];
    const currentParticipantIds=new Set(incomingParticipants.map(p=>p.id));
    const currentDrawIds=new Set(incomingDraws.map(d=>d.id));
    const deletedParticipantIds=[...adminKnownParticipants.keys()].filter(id=>!currentParticipantIds.has(id));
    const deletedDrawIds=[...adminKnownDraws.keys()].filter(id=>!currentDrawIds.has(id));
    const changedParticipants=incomingParticipants.filter(p=>adminKnownParticipants.get(p.id)!==JSON.stringify(p));
    const changedDraws=incomingDraws.filter(d=>adminKnownDraws.get(d.id)!==JSON.stringify(d));
    // جولات الديوان داخل الإعدادات (config) التي يستبدلها حفظ الإدارة كاملة: تُدمج أولاً مع نسخة الخادم (اتحاد، والمغلقة تغلب)
    // كي لا يمحو جهاز آخر بنفس الحساب، فُتح قبل بدء/إغلاق جولة، تلك الجولة عند أي حفظ. فشل القراءة لا يوقف الحفظ.
    let config=payload.config;
    if(isAdmin()&&typeof window.mergeDiwanRounds==="function"){
      try{const {data}=await client().from("diwan_state").select("rounds:payload->config->rounds").eq("id",1).single();const remoteRounds=data?.rounds;if(Array.isArray(remoteRounds)&&remoteRounds.length)config={...config,rounds:window.mergeDiwanRounds(config?.rounds,remoteRounds)}}catch(error){console.warn("Diwan rounds merge skipped",error)}
    }
    const {error}=await client().rpc(isAdmin()?"diwan_admin_save_state":"diwan_staff_save_state",{...(isAdmin()?{}:{p_token:staffToken()}),p_config:config,p_participants:changedParticipants,p_draws:changedDraws,p_deleted_participant_ids:deletedParticipantIds,p_deleted_draw_ids:deletedDrawIds}).abortSignal(timeoutSignal(20000));
    if(error)throw rpcError(error);
    markAdminKnownIds(incomingParticipants,incomingDraws);
  }
  function queueStateSave(payload,onError,onSuccess){if(!isAdmin()&&!isStaff())return;clearTimeout(saveTimer);const snapshot=JSON.parse(JSON.stringify(payload));const myGeneration=++saveGeneration;saveTimer=setTimeout(()=>withRetry(()=>saveState(snapshot),()=>myGeneration!==saveGeneration).then(()=>{if(myGeneration===saveGeneration)onSuccess?.()}).catch(error=>{if(myGeneration===saveGeneration)(onError||console.error)(error)}),450)}

  async function createDraw(draw){const {data,error}=await client().rpc(isAdmin()?"diwan_admin_create_draw":"diwan_staff_create_draw",{...(isAdmin()?{}:{p_token:staffToken()}),p_draw:draw});if(error)throw rpcError(error);return data}
  async function transferParticipant(participantId,committeeId){const {data,error}=await client().rpc(isAdmin()?"diwan_admin_transfer_participant":"diwan_staff_transfer_participant",{...(isAdmin()?{}:{p_token:staffToken()}),p_participant_id:participantId,p_committee_id:committeeId});if(error)throw rpcError(error);return data}
  // يحذف محاولة/جلسة بعينها (draw_id) لا كل تاريخ المشارك — كل مرحلة/إعادة محاولة سحب وجلسة مستقلان الآن.
  async function deleteParticipantDraw(drawId){const {error}=await client().rpc(isAdmin()?"diwan_admin_delete_participant_draw":"diwan_staff_delete_participant_draw",{...(isAdmin()?{}:{p_token:staffToken()}),p_draw_id:drawId});if(error)throw rpcError(error)}
  // قراءة مباشرة (RLS تسمح للإدارة فقط) — تجمع نتائج اللجان المعتمدة لدمجها بـdiwanState، تماماً كـmergeFinalSessionsIntoState بالسنوية.
  async function listSessions(){const {data,error}=await client().from("diwan_exam_sessions").select("id,participant_id,draw_id,committee_id,stage,level,level_name,status,assessment,score,started_at,updated_at,finalized_at").order("updated_at",{ascending:false});if(error)throw error;return data}

  // اللجنة نفسها (بيانات/صلاحيات) تُدار بالكامل من إدارة السنوية (listCommittees/saveCommittee
  // بـwindow.CloudCompetition) — لا نسخة ثانية هنا. الدوال التالية فقط تستهلك جلسة اللجنة
  // الحالية (window.CloudCompetition.context.token) لقراءة/كتابة بيانات ديوان الحفاظ تحديداً.
  async function loadCommitteeState(){const {data,error}=await client().rpc("diwan_committee_load_state",{p_token:committeeToken()});if(error)throw rpcError(error);return {payload:data}}
  async function listCommitteeSessions(){const {data,error}=await client().rpc("diwan_committee_list_sessions",{p_token:committeeToken()});if(error)throw rpcError(error);return data}
  // سحوبات بدأتها/اعتمدتها لجان أخرى (رقم السحب/الحالة/اسم اللجنة فقط) — [] إن لم تُشغَّل diwan-female-committees-open.sql بعد.
  async function listTakenDraws(){try{const {data,error}=await client().rpc("diwan_committee_taken_draws",{p_token:committeeToken()});if(error)return [];return data||[]}catch{return []}}
  async function claimStudent(participantId,drawId,stage,level,levelName){const {data,error}=await client().rpc("diwan_committee_claim_student",{p_token:committeeToken(),p_participant_id:participantId,p_draw_id:drawId,p_stage:stage,p_level:level,p_level_name:levelName||null});if(error)throw rpcError(error);return data}
  async function saveSession(sessionId,assessment,status,score){const {data,error}=await client().rpc("diwan_committee_save_session",{p_token:committeeToken(),p_session_id:sessionId,p_assessment:assessment,p_status:status,p_score:score});if(error)throw rpcError(error);return data}
  // إلغاء اللجنة اختباراً بدأته هي بنفسها طالما لم يُعتمد بعد — مستقل عن deleteParticipantDraw
  // الإدارية أعلاه (تلك تتطلب صلاحية admin ولا يمكن للجنة استدعاءها بجلسة p_token). مفتاح draw_id
  // لا participant_id — نفس المشارك قد يملك محاولات/جلسات سابقة أخرى يجب ألا تتأثر.
  async function cancelSession(drawId){const {error}=await client().rpc("diwan_committee_cancel_session",{p_token:committeeToken(),p_draw_id:drawId});if(error)throw rpcError(error)}
  // جلسة واحدة بعينها بدل قائمة اللجنة الكاملة — لمزامنة موضع الرئيس أثناء رصد العضو (نفس getCommitteeSession بالسنوية).
  async function getSession(sessionId){const {data,error}=await client().rpc("diwan_committee_get_session",{p_token:committeeToken(),p_session_id:sessionId});if(error)throw rpcError(error);return data}
  // تغيير موضع أثناء الاختبار (اعتذار الطالب) — رئيس اللجنة فقط، بحد أقصى مرتين لكل متسابق (نفس replaceCommitteePosition بالسنوية).
  async function replacePosition(participantId,drawId,index,position,assessment){const {data,error}=await client().rpc("diwan_committee_replace_position",{p_token:committeeToken(),p_participant_id:participantId,p_draw_id:drawId,p_position_index:Number(index),p_position:position,p_assessment:assessment});if(error)throw rpcError(error);return data}
  // التراجع عن آخر تغيير موضع (نفس undoCommitteePositionChange بالسنوية).
  async function undoPositionChange(participantId,drawId,index,oldPosition,assessment){const {data,error}=await client().rpc("diwan_committee_undo_position_change",{p_token:committeeToken(),p_participant_id:participantId,p_draw_id:drawId,p_position_index:Number(index),p_old_position:oldPosition,p_assessment:assessment});if(error)throw rpcError(error);return data}
  // استعادة نسخة احتياطية للديوان (المدير فقط) — نفس restoreCompetitionStateInBatches بالسنوية: دفعات، دمج بلا حذف
  // (ما ليس بالملف يبقى)، ثم تحقق من الخادم. عدّاد الشهادات الداخلي لا يرجع للخلف (الأكبر بين الملف والخادم).
  async function restoreStateInBatches(payload,onProgress,batchSize=40){
    if(!isAdmin())throw new Error("استعادة النسخة السحابية للمدير فقط");
    clearTimeout(saveTimer);++saveGeneration;
    const current=await loadState();
    const config={...(payload.config||{}),nextCertificateSeq:Math.max(Number(payload.config?.nextCertificateSeq)||0,Number(current?.payload?.config?.nextCertificateSeq)||0)};
    const participants=payload.participants||[],draws=payload.draws||[],batches=[];
    for(let i=0;i<participants.length;i+=batchSize)batches.push({kind:"participants",items:participants.slice(i,i+batchSize),done:Math.min(i+batchSize,participants.length),total:participants.length});
    for(let i=0;i<draws.length;i+=batchSize)batches.push({kind:"draws",items:draws.slice(i,i+batchSize),done:Math.min(i+batchSize,draws.length),total:draws.length});
    if(!batches.length)batches.push({kind:"participants",items:[],done:0,total:0});
    for(const [index,batch] of batches.entries()){
      try{await withRetry(async()=>{const {error}=await client().rpc("diwan_admin_save_state",{p_config:config,p_participants:batch.kind==="participants"?batch.items:[],p_draws:batch.kind==="draws"?batch.items:[],p_deleted_participant_ids:[],p_deleted_draw_ids:[]}).abortSignal(timeoutSignal(30000));if(error)throw rpcError(error)},()=>false)}
      catch(error){throw new Error(`فشلت دفعة ديوان الحفاظ ${index+1} من ${batches.length} (${batch.kind==="participants"?"المتسابقين":"السحوبات"}): ${error.message}`)}
      onProgress?.({...batch,batchIndex:index+1,batchCount:batches.length});
    }
    const remote=await loadState();
    const remoteParticipantIds=new Set((remote.payload?.participants||[]).map(p=>p.id)),remoteDrawIds=new Set((remote.payload?.draws||[]).map(d=>d.id));
    const missingParticipants=participants.filter(p=>!remoteParticipantIds.has(p.id)).length,missingDraws=draws.filter(d=>!remoteDrawIds.has(d.id)).length;
    if(missingParticipants||missingDraws)throw new Error(`اكتملت دفعات ديوان الحفاظ لكن التحقق فشل: ${missingParticipants} متسابق و${missingDraws} سحب غير موجودين بالسحابة`);
    markAdminKnownIds(remote.payload?.participants,remote.payload?.draws);
    return remote;
  }
  // مسودة تلقائية مؤجَّلة (300ms، نفس queueSessionSave بالسنوية) — cancelQueuedSessionSave تُستدعى
  // قبل أي حفظ مباشر (اعتماد/فتح مراجعة) لمنع مسودة متأخرة من إرجاع الجلسة "قيد الاختبار" بعلامة فارغة.
  let sessionSaveTimer=null;
  const sessionSaveQueue=createRetryingSaveQueue((sessionId,snapshot)=>saveSession(sessionId,snapshot,"in_progress",null));
  function queueSessionSave(sessionId,assessment,onError){sessionSaveQueue.queue(sessionId,assessment,onError)}
  function cancelQueuedSessionSave(){sessionSaveQueue.cancel()}
  function hasPendingSessionSave(){return sessionSaveQueue.hasPending()}

  return {loadState,loadViewerState,listViewerSessions,getStateVersion,saveState,queueStateSave,markAdminKnownIds,createDraw,transferParticipant,deleteParticipantDraw,listSessions,
    loadCommitteeState,listCommitteeSessions,listTakenDraws,claimStudent,saveSession,cancelSession,getSession,replacePosition,undoPositionChange,restoreStateInBatches,queueSessionSave,hasPendingSessionSave,cancelQueuedSessionSave};
})();
