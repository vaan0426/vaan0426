'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {decodeUploads}=require('../editor/uploads.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const next=a=>Math.max(0,...a.map(x=>Number(x.id)||0))+1;
const clean=(v,n=200)=>String(v??'').trim().slice(0,n);
const email=v=>{v=clean(v).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))throw fail('Въведи валиден имейл.');return v};
function password(value){if(typeof value!=='string'||value.length<8||value.length>128)throw fail('Паролата трябва да съдържа между 8 и 128 знака.');const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(value,salt,64).toString('hex')}
function verifies(value,encoded){const [salt,key]=String(encoded||'').split(':');const calculated=crypto.scryptSync(String(value).slice(0,128),salt||'missing-account',64);return !!key&&key.length===128&&crypto.timingSafeEqual(calculated,Buffer.from(key,'hex'))}
function defaults(){return {version:2,users:[{id:2,name:'Цветомила Димитрова',email:'',phone:'',role:'editor',status:'active',verified:false},{id:3,name:'Администратор',username:'admin',email:'',phone:'',role:'admin',status:'active',verified:false}],helpTypes:[{id:1,title:'Индивидуални консултации',price:6000,active:false},{id:2,title:'Стрес и тревожност',price:6500,active:false},{id:3,title:'Отношения и лични граници',price:6500,active:false},{id:4,title:'Промяна и себеопознаване',price:6000,active:false}],slots:[],bookings:[],packages:[],wallets:[],events:[],pages:[{id:1,slug:'home',title:'По-близо до себе си.',body:'Понякога първата стъпка е да си дадеш пространство. Да спреш, да бъдеш чут и да започнеш разговор.',published:true},{id:2,slug:'approach',title:'Нашият подход',body:'Всяка среща започва с внимание към човека и неговата история.',published:true}],cart:[],orders:[],messages:[],media:[],audit:[],settings:{currency:'EUR',timezone:'Europe/Sofia',stripeConnected:false,emailConnected:false,contactEmail:'',contactPhone:'',address:'',onlineInfo:'',superdocDraft:null}}}
function createPlatform(root,editor,options={}){
 const dir=path.join(root,'backups','.site-platform-private');fs.mkdirSync(dir,{recursive:true});
 const filename=path.join(dir,'platform.sqlite');const db=new DatabaseSync(filename);
 db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS credentials (user_id INTEGER PRIMARY KEY, password TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1)');
 if(!db.prepare('SELECT id FROM state WHERE id=1').get())db.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify(defaults()));
 const load=()=>JSON.parse(db.prepare('SELECT json FROM state WHERE id=1').get().json);
 const credential=id=>db.prepare('SELECT * FROM credentials WHERE user_id=?').get(id);
 function backup(){const target=path.join(root,'backups','before-platform-write-'+Date.now()+'-'+crypto.randomUUID().slice(0,8));fs.mkdirSync(target,{recursive:true});const dest=path.join(target,'platform.sqlite');fs.copyFileSync(filename,dest);const hash=sha(fs.readFileSync(filename));if(hash!==sha(fs.readFileSync(dest)))throw Error('Database backup mismatch');fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify([{path:'backups/.site-platform-private/platform.sqlite',sha256:hash}],null,2));return path.relative(root,target).replaceAll('\\','/')}
 function transaction(fn){const saved=backup();db.exec('BEGIN IMMEDIATE');try{const s=load(),result=fn(s);db.prepare('UPDATE state SET json=? WHERE id=1').run(JSON.stringify(s));db.exec('COMMIT');return {result,backup:saved}}catch(e){db.exec('ROLLBACK');throw e}}
 function provision(value){if(credential(3))return false;transaction(()=>db.prepare('INSERT INTO credentials(user_id,password) VALUES(3,?)').run(password(value)));return true}
 if(options.adminPassword||process.env.SITE_ADMIN_PASSWORD)provision(options.adminPassword||process.env.SITE_ADMIN_PASSWORD);
 if(!load().schemaRevision)transaction(s=>{const home=s.pages.find(p=>p.slug==='home'),approach=s.pages.find(p=>p.slug==='approach');if(home?.title==='По-близо до себе си.'){home.titleEn='Closer to yourself.';home.bodyEn='Sometimes the first step is to give yourself space. To pause, be heard and start a conversation.'}if(approach?.title==='Нашият подход'){approach.titleEn='Our approach';approach.bodyEn='Every meeting begins with attention to the person and their story.'}const names=['Individual consultations','Stress and anxiety','Relationships and personal boundaries','Change and self-discovery'];s.helpTypes.forEach((h,i)=>{if(!h.titleEn&&names[i])h.titleEn=names[i]});s.schemaRevision=1});
 function validateSession(session){const u=load().users.find(x=>x.id===session.userId),c=credential(session.userId);return !!u&&u.status==='active'&&u.role===session.role&&c?.version===session.credentialVersion}
 function auth(req){const a=editor.session(req);if(!a)return null;if(!a.userId)return {...a,userId:3};return validateSession(a)?a:null}
 function user(s,a){const u=s.users.find(x=>x.id===a?.userId);if(!u||u.status!=='active')throw fail('Влез в профила си, за да продължиш.',401);return u}
 function admin(s,a){const u=user(s,a);if(a.role!=='admin'||u.role!=='admin')throw fail('Необходим е администраторски достъп.',403);return u}
 function log(s,a,action,target){s.audit.unshift({id:next(s.audit),at:new Date().toISOString(),actor:a.userId,action,target});s.audit=s.audit.slice(0,3000)}
 function safeUser(u){const {password,passwordHash,internalNote,...value}=u;return value}
 function project(s,a){const u=s.users.find(x=>x.id===a?.userId);const staff=a?.role==='admin';return {...s,users:staff?s.users.map(x=>({...safeUser(x),internalNote:x.internalNote||''})):u?[safeUser(u),...s.users.filter(x=>x.role==='editor').map(x=>({id:x.id,name:x.name,role:x.role,status:x.status}))]:s.users.filter(x=>x.role==='editor').map(x=>({id:x.id,name:x.name,role:x.role,status:x.status})),helpTypes:staff?s.helpTypes:s.helpTypes.filter(x=>x.active),slots:staff?s.slots:s.slots.filter(x=>x.enabled&&Date.parse(x.start)>Date.now()).map(x=>({...x,occupied:s.bookings.some(b=>b.slotId===x.id&&b.status!=='rejected'&&b.status!=='cancelled')})),bookings:staff?s.bookings:s.bookings.filter(x=>x.userId===u?.id).map(({internalNote,...x})=>x),events:staff?s.events:s.events.filter(x=>x.active),packages:staff?s.packages:s.packages.filter(x=>x.active),pages:staff?s.pages:s.pages.filter(x=>x.published),cart:s.cart.filter(x=>x.userId===u?.id),orders:staff?s.orders:s.orders.filter(x=>x.userId===u?.id),wallets:staff?s.wallets:s.wallets.filter(x=>x.userId===u?.id),audit:staff?s.audit:[],messages:staff?s.messages:[],media:staff?s.media:[],settings:staff?s.settings:{currency:s.settings.currency,timezone:s.settings.timezone,contactEmail:s.settings.contactEmail,contactPhone:s.settings.contactPhone,address:s.settings.address,onlineInfo:s.settings.onlineInfo,stripeConnected:false,emailConnected:false},currentUser:u?safeUser(u):null,csrf:a?.csrf||'',authenticated:!!u,admin:staff,ready:!!credential(3)}}
 function free(s,id,except){return s.slots.find(x=>x.id===Number(id)&&x.enabled&&Date.parse(x.start)>Date.now()&&!s.bookings.some(b=>b.id!==except&&b.slotId===x.id&&!['rejected','cancelled'].includes(b.status)))}
 function price(v){if(!Number.isInteger(v)||v<0||v>10000000)throw fail('Невалидна цена.');return v}
 function date(v){if(!Number.isFinite(Date.parse(v)))throw fail('Невалидна дата.');return new Date(v).toISOString()}
 function integer(v,min,max){if(!Number.isInteger(v)||v<min||v>max)throw fail('Невалидна числова стойност.');return v}
 function record(s,a,collection,data){
  admin(s,a);if(!['pages','helpTypes','packages','events','slots','users'].includes(collection))throw fail('Невалиден модул.');let item=data.id?s[collection].find(x=>x.id===Number(data.id)):null;if(data.id&&!item)throw fail('Записът липсва.',404);
  if(collection==='users'){if(!item)throw fail('Създаването на клиентски профил е през регистрация.');if(item.role!=='user')throw fail('Служебните профили не могат да се замразяват.');item.status=data.status==='frozen'?'frozen':'active';log(s,a,'Статус на потребител',item.id);return}
  const allowed={pages:['title','slug','body','titleEn','bodyEn','published'],helpTypes:['title','titleEn','price','active'],packages:['title','titleEn','price','credits','active','description','descriptionEn'],events:['title','titleEn','description','descriptionEn','start','price','psychologistId','capacity','active','smallImage','largeImage'],slots:['start','duration','psychologistId','enabled','mode']}[collection];
  const value={...item,...Object.fromEntries(allowed.filter(k=>k in data).map(k=>[k,data[k]]))};
  for(const k of ['title','titleEn','description','descriptionEn','body','bodyEn','slug'])if(k in value)value[k]=clean(value[k],['body','bodyEn'].includes(k)?20000:k.startsWith('description')?4000:200);
  if(collection!=='slots'&&!value.title)throw fail('Заглавието е задължително.');
  if('price'in value)price(value.price);if('credits'in value)integer(value.credits,1,100);if('capacity'in value)integer(value.capacity,1,10000);
  for(const key of ['active','published','enabled'])if(key in value)value[key]=value[key]===true;
  if(['events','slots'].includes(collection)){value.start=date(value.start);value.psychologistId=2;if(Date.parse(value.start)<=Date.now())throw fail('Часът трябва да е в бъдещето.');}
  if(['helpTypes','events','packages'].includes(collection))price(value.price);
  if(collection==='packages')integer(value.credits,1,100);
  if(collection==='slots'&&!['office','online','either',undefined].includes(value.mode))throw fail('Избери формат на срещата.');
  if(collection==='slots'){integer(value.duration,15,240);if(s.bookings.some(b=>b.slotId===item?.id&&!['rejected','cancelled'].includes(b.status)))throw fail('Премести или анулирай резервацията първо.');if(s.slots.some(x=>x.id!==item?.id&&x.enabled&&value.enabled&&x.psychologistId===2&&Date.parse(x.start)<Date.parse(value.start)+value.duration*60000&&Date.parse(x.start)+x.duration*60000>Date.parse(value.start)))throw fail('Графикът се припокрива с друг час.');}
  if(collection==='pages'){if(!/^[a-z][a-z0-9-]*$/.test(value.slug))throw fail('Адресът използва латински букви и тирета.');if(s.pages.some(x=>x.id!==item?.id&&x.slug===value.slug))throw fail('Адресът вече се използва.');if(item?.slug==='home'&&(value.slug!=='home'||!value.published))throw fail('Началната страница трябва да остане публикувана.');}
  if(collection==='events'){for(const k of ['smallImage','largeImage'])if(value[k]&&!/^\/?platform\/images\/[a-zA-Z0-9_.-]+$/.test(value[k]))throw fail('Избери снимка от медийната библиотека.');const used=s.orders.filter(o=>o.status!=='cancelled').flatMap(o=>o.items).filter(i=>i.kind==='event'&&i.productId===item?.id).length;if(value.capacity<used)throw fail('Капацитетът е по-малък от записаните участници.');}
  if(item)Object.assign(item,value);else s[collection].push({id:next(s[collection]),...value});log(s,a,'Редакция: '+collection,item?.id||'нов');
 }

 function findArticle(id){
  if(typeof id!=='string'||!/^[a-z0-9][a-z0-9-]{0,159}$/.test(id))throw fail('Невалидна публикация.');
  const article=JSON.parse(fs.readFileSync(path.join(root,'platform/news/articles.json'),'utf8')).articles.find(x=>x.id===id);
  if(!article)throw fail('Публикацията не е намерена.',404);
  return article;
 }
 function visibleComments(s,articleId){
  return s.messages.filter(m=>m.articleId===articleId&&m.consent===true&&m.published===true&&typeof m.commentText==='string')
   .sort((a,b)=>b.id-a.id).slice(0,5).map(m=>({text:m.commentText,createdAt:m.createdAt}));
 }
 function execute(s,a,name,args){
  const u=user(s,a),staff=a.role==='admin';
  if(name==='createSlots'){
   admin(s,a);
   const batch=args[0];
   if(!Array.isArray(batch)||!batch.length||batch.length>100)throw fail('Избери от 1 до 100 часа.');
   for(const slot of batch)record(s,a,'slots',{start:slot.start,duration:slot.duration,mode:slot.mode,enabled:true});
   return {count:batch.length};
  }
  if(name==='updateRecord'){record(s,a,...args);return}
  if(name==='deleteRecord'){admin(s,a);const [collection,id]=args;if(!['pages','slots','helpTypes','events','packages'].includes(collection))throw fail('Невалиден модул.');const item=s[collection].find(x=>x.id===Number(id));if(!item)throw fail('Записът липсва.');if(item.slug==='home')throw fail('Началната страница не може да се изтрие.');if((collection==='slots'&&s.bookings.some(b=>b.slotId===item.id))||(collection==='helpTypes'&&s.bookings.some(b=>b.helpId===item.id))||(['events','packages'].includes(collection)&&s.orders.some(o=>o.items.some(i=>i.productId===item.id&&i.kind===(collection==='events'?'event':'package')))))throw fail('Използван запис не се изтрива. Направи го неактивен.');s[collection]=s[collection].filter(x=>x.id!==item.id);log(s,a,'Изтриване: '+collection,item.id);return}
  if(name==='book'){const [slotId,helpId,note,format]=args,slot=free(s,slotId),help=s.helpTypes.find(x=>x.id===Number(helpId)&&x.active);if(!slot||!help)throw fail('Часът вече е зает или услугата е неактивна.',409);const mode=slot.mode==='either'?format:slot.mode||'office';if(!['office','online'].includes(mode))throw fail('Избери формат на консултацията.');const b={id:next(s.bookings),mode,duration:slot.duration,service:help.title,serviceEn:help.titleEn,userId:u.id,slotId:slot.id,psychologistId:2,helpId:help.id,price:help.price,status:'pending',originalStart:slot.start,currentStart:slot.start,publicNote:clean(note,1000),internalNote:'',payment:'undecided',approvedAt:null,createdAt:new Date().toISOString()};s.bookings.push(b);log(s,a,'Нова резервация',b.id);return b}
  if(name==='changeBooking'){admin(s,a);const [id,action,,extra]=args,b=s.bookings.find(x=>x.id===Number(id));if(!b)throw fail('Резервацията липсва.');if(action==='approve'){if(b.approvedAt||['rejected','cancelled'].includes(b.status))throw fail('Заявката вече е обработена.');const wallet=s.wallets.find(w=>w.userId===b.userId&&w.remaining>0);if(wallet){wallet.remaining--;b.walletId=wallet.id;b.payment='package'}else b.payment='choose';b.approvedAt=new Date().toISOString();b.status='accepted'}else if(action==='reject'){if(b.approvedAt)throw fail('Използвай анулиране за потвърден час.');b.status='rejected'}else if(action==='cancel'){if(['cancelled','rejected'].includes(b.status))throw fail('Заявката вече е отменена.');if(b.walletId){const w=s.wallets.find(x=>x.id===b.walletId);if(w)w.remaining=Math.min(w.total,w.remaining+1);delete b.walletId}b.status='cancelled';b.payment=b.payment==='package'?'undecided':b.payment}else if(action==='move'){if(['rejected','cancelled'].includes(b.status))throw fail('Отменен час не се мести.');const slot=free(s,extra,b.id);if(!slot)throw fail('Новият час не е свободен.',409);b.slotId=slot.id;b.duration=slot.duration;b.mode=slot.mode==='either'?b.mode||'office':slot.mode||'office';b.currentStart=slot.start;b.status='moved'}else if(action==='note')b.internalNote=clean(extra,2000);else if(action==='paid'){if(!b.approvedAt||!['choose','onsite'].includes(b.payment))throw fail('Няма дължимо плащане.');b.payment='paid'}else throw fail('Непознато действие.');log(s,a,'Резервация: '+action,b.id);return}
  if(name==='paymentMethod'){const [id,method]=args,b=s.bookings.find(x=>x.id===Number(id)&&x.userId===u.id);if(!b?.approvedAt||!['choose','onsite'].includes(b.payment)||method!=='onsite')throw fail('Невалиден начин на плащане.');b.payment='onsite';log(s,a,'Плащане на място',b.id);return}
  if(name==='addCart'){const [kind,id]=args;if(!['package','event'].includes(kind))throw fail('Невалиден продукт.');const p=(kind==='package'?s.packages:s.events).find(x=>x.id===Number(id)&&x.active);if(!p)throw fail('Продуктът не е наличен.');if(s.cart.some(x=>x.userId===u.id&&x.kind===kind&&x.productId===p.id))throw fail('Вече е в количката.');s.cart.push({id:next(s.cart),userId:u.id,kind,productId:p.id});return}
  if(name==='removeCart'){s.cart=s.cart.filter(x=>x.userId!==u.id||x.id!==Number(args[0]));return}
  if(name==='checkout'){const rows=s.cart.filter(x=>x.userId===u.id);if(!rows.length)throw fail('Количката е празна.');const items=rows.map(r=>{const p=(r.kind==='package'?s.packages:s.events).find(x=>x.id===r.productId&&x.active);if(!p)throw fail('Продуктът не е активен.');if(r.kind==='event'){const orders=s.orders.filter(x=>x.status!=='cancelled');if(Date.parse(p.start)<=Date.now()||orders.flatMap(o=>o.items).filter(i=>i.kind==='event'&&i.productId===p.id).length>=p.capacity)throw fail('Няма свободни места.',409);if(orders.some(o=>o.userId===u.id&&o.items.some(i=>i.kind==='event'&&i.productId===p.id)))throw fail('Вече си записан за това събитие.');}return {kind:r.kind,productId:p.id,title:p.title,titleEn:p.titleEn||p.title,price:p.price,credits:p.credits||null}});const o={id:next(s.orders),userId:u.id,items,total:items.reduce((n,i)=>n+i.price,0),method:'onsite',status:'awaiting_payment',createdAt:new Date().toISOString()};s.orders.push(o);s.cart=s.cart.filter(x=>x.userId!==u.id);log(s,a,'Нова поръчка',o.id);return o}
  if(name==='markPaid'){admin(s,a);const o=s.orders.find(x=>x.id===Number(args[0]));if(!o||o.status!=='awaiting_payment')throw fail('Поръчката вече е обработена.');for(const item of o.items)if(item.kind==='package')s.wallets.push({id:next(s.wallets),userId:o.userId,packageId:item.productId,title:item.title,titleEn:item.titleEn||item.title,activatedAt:new Date().toISOString(),remaining:item.credits,total:item.credits,orderId:o.id});o.status='paid';o.paidAt=new Date().toISOString();log(s,a,'Получено плащане на място',o.id);return}
  if(name==='cancelOrder'){admin(s,a);const o=s.orders.find(x=>x.id===Number(args[0]));if(!o||o.status!=='awaiting_payment')throw fail('Само неплатена поръчка може да се анулира.');o.status='cancelled';log(s,a,'Анулирана поръчка',o.id);return}
  if(name==='clientNote'){
   admin(s,a);
   const person=s.users.find(x=>x.id===args[0]&&x.role==='user');
   if(!person)throw fail('Профилът липсва.',404);
   person.internalNote=clean(args[1],2000);log(s,a,'Служебна бележка към профил',person.id);return;
  }
  if(name==='profile'){const d=args[0]||{};if(!clean(d.name))throw fail('Името е задължително.');u.name=clean(d.name,100);u.phone=clean(d.phone,40);if(d.email){const e=email(d.email);if(s.users.some(x=>x.id!==u.id&&x.email===e))throw fail('Имейлът се използва.');u.email=e}log(s,a,'Редакция на профил',u.id);return}
  if(name==='password'){const [old,value]=args,c=credential(u.id);if(!c||!verifies(old,c.password))throw fail('Текущата парола е неправилна.',401);db.prepare('UPDATE credentials SET password=?,version=version+1 WHERE user_id=?').run(password(value),u.id);log(s,a,'Сменена парола',u.id);return {reauthenticate:true}}
  if(name==='settings'){admin(s,a);const d=args[0]||{};for(const key of ['contactEmail','contactPhone','address','onlineInfo'])if(key in d)s.settings[key]=clean(d[key],1000);if('superdocDraft'in d){const v=d.superdocDraft;if(v&&(!/^https:\/\/superdoc\.bg\/lekar\/[a-zA-Z0-9_-]+\/?$/.test(v.profileUrl)||!/^[\w-]{0,80}$/.test(v.calendarId)))throw fail('Невалиден профил в Супердок.');s.settings.superdocDraft=v?{profileUrl:v.profileUrl,calendarId:v.calendarId}:null}log(s,a,'Настройки','site');return}
  if(name==='moderateComment'){
   admin(s,a);
   const [id,publish]=args,m=s.messages.find(x=>x.id===id);
   if(!m?.articleId||m.consent!==true||typeof m.commentText!=='string'||typeof publish!=='boolean')throw fail('Няма разрешение за публикуване.',403);
   if(publish)findArticle(m.articleId);
   m.published=publish;m.read=true;
   log(s,a,publish?'Публикуван коментар':'Скрит коментар',m.id);return;
  }
  if(name==='messageStatus'){admin(s,a);const m=s.messages.find(x=>x.id===Number(args[0]));if(!m)throw fail('Съобщението липсва.');m.read=!!args[1];log(s,a,'Обработено запитване',m.id);return}
  throw fail('Непозната операция.',404);
 }
 const attempts=new Map();function limited(req,kind,max){const key=kind+':'+req.socket.remoteAddress;let entry=attempts.get(key);if(!entry||entry.until<Date.now()){entry={count:0,until:Date.now()+60000};attempts.set(key,entry)}if(++entry.count>max)throw fail('Твърде много опити. Изчакай минута.',429)}
 async function body(req,max=100000){let n=0,parts=[];for await(const chunk of req){n+=chunk.length;if(n>max)throw fail('Заявката е прекалено голяма.',413);parts.push(chunk)}try{return JSON.parse(Buffer.concat(parts).toString('utf8'))}catch{throw fail('Невалидна JSON заявка.')}}
 const send=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))};
 async function handle(req,res,url){
  if(!url.pathname.startsWith('/api/'))return false;
  try{
   const origin='http://'+req.headers.host;if(req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')throw fail('Чужд произход.',403);
   const a=auth(req),route=url.pathname.slice(5);
   if(req.method==='GET'&&route==='article-comments'){
    const article=findArticle(url.searchParams.get('article'));
    send(res,200,{comments:visibleComments(load(),article.id)});return true;
   }
   if(req.method==='GET'&&route==='state'){send(res,200,project(load(),a));return true}
   if(req.method==='GET'&&route==='export'){admin(load(),a);res.setHeader('Content-Disposition','attachment; filename="psychology-data-'+new Date().toISOString().slice(0,10)+'.json"');send(res,200,{exportedAt:new Date().toISOString(),state:project(load(),a)});return true}
   if(req.method!=='POST')throw fail('Неподдържан метод.',405);
   if(req.headers.origin!==origin||!String(req.headers['content-type']).startsWith('application/json'))throw fail('Невалидна заявка.',403);
   if(!['auth/login','auth/register','contact','article-comments'].includes(route)&&(!a||req.headers['x-site-csrf']!==a.csrf))throw fail('Влез отново в профила си.',a?403:401);
   const d=await body(req,route==='media'?14000000:100000);
   if(route==='auth/login'){limited(req,'login',10);const s=load(),login=clean(d.username).toLowerCase(),u=s.users.find(x=>(x.username&&x.username===login)||(x.email&&x.email.toLowerCase()===login)),c=u&&credential(u.id);if(!verifies(d.password,c?.password)||!u||u.status!=='active')throw fail('Невалиден потребител или парола.',401);const access=editor.signIn(res,{role:u.role,userId:u.id,credentialVersion:c.version});send(res,200,{...access,user:safeUser(u)});return true}
   if(route==='auth/register'){limited(req,'register',5);const e=email(d.email),name=clean(d.name,100);if(!name)throw fail('Името е задължително.');const encoded=password(d.password);let created;transaction(s=>{if(s.users.some(x=>x.email===e))throw fail('Имейлът вече се използва.',409);created={id:next(s.users),name,email:e,phone:clean(d.phone,40),role:'user',status:'active',verified:false};s.users.push(created);db.prepare('INSERT INTO credentials(user_id,password) VALUES(?,?)').run(created.id,encoded);log(s,{userId:created.id},'Регистрация',created.id)});const access=editor.signIn(res,{role:'user',userId:created.id,credentialVersion:1});send(res,201,{...access,user:created});return true}
   if(route==='auth/logout'){editor.signOut(req,res);send(res,200,{ok:true});return true}
   if(route==='article-comments'){
    limited(req,'contact',5);
    const article=findArticle(d.articleId),name=clean(d.name,100),e=email(d.email),text=clean(d.text,1501);
    if(d.website||!name||text.length<5||text.length>1500)throw fail('Провери полетата за коментара.');
    const message='[article-comment:v1]\n'+JSON.stringify({articleId:article.id,title:article.title.slice(0,300),titleEn:(article.en?.title||article.title).slice(0,300),text});
    transaction(s=>s.messages.unshift({id:next(s.messages),name,email:e,message,articleId:article.id,commentText:text,consent:d.consent===true,published:false,read:false,createdAt:new Date().toISOString()}));
    send(res,201,{ok:true});return true;
   }
   if(route==='contact'){limited(req,'contact',5);if(d.website)throw fail('Невалидно запитване.');const name=clean(d.name,100),e=email(d.email),message=clean(d.message,4000);if(!name||message.length<5)throw fail('Попълни име и съобщение.');transaction(s=>s.messages.unshift({id:next(s.messages),name,email:e,message,read:false,createdAt:new Date().toISOString()}));send(res,201,{ok:true});return true}
   if(route==='action'){if(!Array.isArray(d.args)||d.args.length>6)throw fail('Невалидни параметри.');const outcome=transaction(s=>execute(s,a,d.name,d.args));send(res,200,{state:project(load(),auth(req)),result:outcome.result,backup:outcome.backup});return true}
   if(route==='media'){admin(load(),a);const id=crypto.randomUUID(),upload=decodeUploads([d.image],id)[0];if(!upload)throw fail('Избери снимка.');const asset='platform/images/media-'+id+'.'+upload.original.ext,full=path.join(root,asset);const folder=path.dirname(full);if(fs.realpathSync(folder).toLowerCase()!==folder.toLowerCase())throw fail('Невалидна медийна папка.');const saved=backup();fs.writeFileSync(path.join(root,saved,'new-media.json'),JSON.stringify({path:asset,existed:false,sha256:sha(upload.original.bytes)}));fs.writeFileSync(full,upload.original.bytes,{flag:'wx'});try{transaction(s=>{s.media.unshift({id:next(s.media),name:clean(upload.name,200),url:'/'+asset,size:upload.original.bytes.length,createdAt:new Date().toISOString()});log(s,a,'Качена снимка',asset)})}catch(e){fs.unlinkSync(full);throw e}send(res,201,{state:project(load(),a),url:'/'+asset});return true}
   throw fail('Непознат адрес.',404);
  }catch(error){send(res,error.status||500,{error:error.status?error.message:'Записът не завърши. Данните са запазени; провери мястото и връзката.'});return true}
 }
 const cmsContext=()=>load().pages.map(p=>({...p,baseSha256:sha(JSON.stringify(p))}));
 function applyCms(edits,original){const seen=new Set();const outcome=transaction(s=>{for(const edit of edits){const old=original.find(p=>p.id===edit.id),current=s.pages.find(p=>p.id===edit.id);if(!old||!current||seen.has(edit.id)||old.baseSha256!==edit.baseSha256||sha(JSON.stringify(current))!==edit.baseSha256)throw fail('Страницата е променена междувременно. Избери я отново.',409);seen.add(edit.id);for(const key of ['title','body','titleEn','bodyEn'])if(typeof edit[key]!=='string'||!edit[key].trim()||edit[key].length>(key.startsWith('body')?20000:200))throw fail('Невалиден текст за CMS страницата.');record(s,{userId:3,role:'admin'},'pages',{...current,title:edit.title,body:edit.body,titleEn:edit.titleEn,bodyEn:edit.bodyEn})}return [...seen].map(id=>'CMS: '+s.pages.find(p=>p.id===id).slug)});return {changed:outcome.result,backup:outcome.backup,checks:['Проверени SHA-256 версии, резервно копие и SQLite транзакция.']}}
 return {handle,validateSession,provision,close:()=>db.close(),load,filename,cmsContext,applyCms};
}
module.exports={createPlatform,defaults,verifies};
