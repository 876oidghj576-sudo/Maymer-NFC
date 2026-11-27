const params=new URLSearchParams(location.search);
const roomId=params.get('room');
const joinToken=params.get('key');

function createDeviceId(){
 const storageKey=`maymer-nfc-device:${roomId}`;
 let id=null;
 try{id=localStorage.getItem(storageKey)}catch{}
 if(id&&/^[a-f0-9]{32}$/i.test(id))return id;
 const bytes=new Uint8Array(16);
 crypto.getRandomValues(bytes);
 id=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 try{localStorage.setItem(storageKey,id)}catch{}
 return id;
}

const deviceId=roomId&&joinToken?createDeviceId():null;
const sdk='https://www.gstatic.com/firebasejs/13.4.0/';
let db,uid,statusRef,memberRef,ctx,unlocked=false,pendingCommand=null,serverOffset=0,wakeLock=null,fullscreenRequested=false,activeAudio=null,heartbeatTimer=null;
const seen=new Set(),soundCatalog=new Map(),audioUrls=new Map();
const localKey=`maymer-nfc-seen:${roomId||''}:${deviceId||''}`;
try{for(const id of JSON.parse(localStorage.getItem(localKey)||'[]'))seen.add(id)}catch{}
function saveSeen(id){seen.add(id);try{localStorage.setItem(localKey,JSON.stringify([...seen].slice(-40)))}catch{}}
function status(patch){if(!db||!statusRef)return;import(sdk+'firebase-database.js').then(m=>m.update(statusRef,patch)).catch(()=>{});}
function enterFullscreen(){
 const element=document.documentElement;
 if(document.fullscreenElement||fullscreenRequested)return;
 if(typeof element.requestFullscreen!=='function')return;
 fullscreenRequested=true;
 try{
  const result=element.requestFullscreen({navigationUI:'hide'});
  if(result&&typeof result.catch==='function')
   result.catch(()=>{fullscreenRequested=false});
 }catch(e){fullscreenRequested=false}
}
async function unlockAudio(){try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;ctx??=new C();await ctx.resume();const o=ctx.createOscillator(),g=ctx.createGain();g.gain.value=0;o.connect(g);g.connect(ctx.destination);o.start();o.stop(ctx.currentTime+.01);unlocked=ctx.state==='running';status({audioReady:unlocked,lastError:unlocked?'':'audio-needs-user-gesture'});if(unlocked&&pendingCommand){const item=pendingCommand;pendingCommand=null;play(item.id,item.command)}}catch{status({audioReady:false,lastError:'audio-blocked'})}}
const startButton=document.getElementById('startReceiver');
if(startButton){
 startButton.addEventListener('click',()=>{
  enterFullscreen();
  unlockAudio();
  startButton.remove();
 },{once:true});
}
function tone(freq,start,duration,wave,volume){const o=ctx.createOscillator(),g=ctx.createGain();o.type=wave;o.frequency.value=freq;g.gain.setValueAtTime(0,ctx.currentTime+start);g.gain.linearRampToValueAtTime(Math.max(.001,volume),ctx.currentTime+start+.025);g.gain.setValueAtTime(Math.max(.001,volume),ctx.currentTime+start+duration-.04);g.gain.linearRampToValueAtTime(.001,ctx.currentTime+start+duration);o.connect(g);g.connect(ctx.destination);o.start(ctx.currentTime+start);o.stop(ctx.currentTime+start+duration)}
function removeCurrent(id){if(!db||!roomId||!deviceId||!id)return;import(sdk+'firebase-database.js').then(m=>m.runTransaction(m.ref(db,`rooms/${roomId}/devices/${deviceId}/commands/current`),current=>current&&current.child('id').val()===id?null:undefined,{applyLocally:false})).catch(()=>{})}
function clearCachedSound(id){const url=audioUrls.get(id);if(url)URL.revokeObjectURL(url);audioUrls.delete(id);if(activeAudio&&activeAudio.src===url){activeAudio.pause();activeAudio=null}}
function syncCatalog(snapshot){const next=new Map();snapshot.forEach(child=>{const item=child.val()||{};if(!item.deleting)next.set(child.key,item)});for(const id of audioUrls.keys())if(!next.has(id))clearCachedSound(id);soundCatalog.clear();for(const [id,item] of next)soundCatalog.set(id,item)}
async function getSoundUrl(soundId){if(audioUrls.has(soundId))return audioUrls.get(soundId);const dbm=await import(sdk+'firebase-database.js');let meta=soundCatalog.get(soundId);if(!meta){const m=await dbm.get(dbm.ref(db,`rooms/${roomId}/soundLibrary/${soundId}`));if(!m.exists()||m.child('deleting').val())throw Error('sound-removed');meta=m.val();soundCatalog.set(soundId,meta)}if(typeof meta.downloadUrl==='string'&&meta.downloadUrl.startsWith('https://')){audioUrls.set(soundId,meta.downloadUrl);return meta.downloadUrl}const total=Number(meta.chunks)||0;if(total<1||total>64)throw Error('sound-invalid');const parts=[];for(let start=0;start<total;start+=4){const batch=[];for(let i=start;i<Math.min(total,start+4);i++){const key=String(i).padStart(5,'0');batch.push(dbm.get(dbm.ref(db,`rooms/${roomId}/sounds/${soundId}/chunks/${key}`)))}const snapshots=await Promise.all(batch);for(const snap of snapshots){if(!snap.exists())throw Error('sound-incomplete');const raw=atob(snap.val());const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);parts.push(bytes)}}const url=URL.createObjectURL(new Blob(parts,{type:meta.mimeType||'audio/mpeg'}));audioUrls.set(soundId,url);return url}
async function playLibrary(id,c){try{const url=await getSoundUrl(c.soundId);const dbm=await import(sdk+'firebase-database.js');const latest=await dbm.get(dbm.ref(db,`rooms/${roomId}/devices/${deviceId}/commands/current`));if(!latest.exists()||latest.child('id').val()!==id)return;const audio=new Audio(url);audio.preload='auto';audio.volume=Math.max(0,Math.min(100,Number(c.volume)||0))/100;if(activeAudio)activeAudio.pause();activeAudio=audio;await audio.play();saveSeen(id);removeCurrent(id);status({audioReady:true,lastError:''})}catch(e){if(String(e).includes('NotAllowedError')||!unlocked){pendingCommand={id,command:c};status({audioReady:false,lastError:'audio-needs-user-gesture'});return}saveSeen(id);removeCurrent(id);status({audioReady:unlocked,lastError:String(e).slice(0,80)})}}
function play(id,c){if(!id)return;if(seen.has(id)){removeCurrent(id);return}const now=Date.now()+serverOffset;if(typeof c.createdAt!=='number'||now-c.createdAt>Math.min(c.ttlMs||300000,300000)||c.createdAt>now+60000){saveSeen(id);removeCurrent(id);return}if(!unlocked||!ctx||ctx.state!=='running'){pendingCommand={id,command:c};status({audioReady:false,lastError:'audio-needs-user-gesture'});return}if(c.type==='librarySound'){playLibrary(id,c);return}const level=Math.max(0,Math.min(100,Number(c.volume)||0))/100*.22;if(level===0){saveSeen(id);removeCurrent(id);status({audioReady:true,lastError:''});return}const t=c.soundId;const seq=t==='alarm'?[[740,0,.22,'square'],[740,.34,.22,'square'],[740,.68,.5,'square']]:t==='chime'?[[660,0,.34,'sine'],[880,.23,.5,'sine']]:[[880,0,.18,'sine']];for(const [f,s,d,w] of seq)tone(f,s,d,w,level);saveSeen(id);removeCurrent(id);status({audioReady:true,lastError:''})}
async function start(){
 if(!roomId||!joinToken||!deviceId){
  console.warn('Maymer NFC: missing room or join token');
  return;
 }
 try{
  const [{firebaseConfig},appM,authM,dbM]=await Promise.all([
   import('../../firebase/config.js'),
   import(sdk+'firebase-app.js'),
   import(sdk+'firebase-auth.js'),
   import(sdk+'firebase-database.js')
  ]);
  if(!firebaseConfig.apiKey||!firebaseConfig.databaseURL||!firebaseConfig.projectId||!firebaseConfig.appId)return;

  const app=appM.getApps().length?appM.getApp():appM.initializeApp(firebaseConfig);
  const auth=authM.getAuth(app);
  db=dbM.getDatabase(app,firebaseConfig.databaseURL);

  if(!auth.currentUser||!auth.currentUser.isAnonymous)await authM.signInAnonymously(auth);
  uid=auth.currentUser.uid;

  statusRef=dbM.ref(db,`rooms/${roomId}/devices/${deviceId}/status`);
  memberRef=dbM.ref(db,`rooms/${roomId}/members/${uid}`);
  const metaRef=dbM.ref(db,`rooms/${roomId}/devices/${deviceId}/meta`);
  const commandRef=dbM.ref(db,`rooms/${roomId}/devices/${deviceId}/commands/current`);

  dbM.onValue(dbM.ref(db,'.info/serverTimeOffset'),snap=>{
   serverOffset=Number(snap.val())||0;
  });

  const connected=dbM.ref(db,'.info/connected');
  let listenersAttached=false;

  const heartbeat=()=>dbM.update(statusRef,{
   online:true,
   uid,
   audioReady:unlocked,
   lastSeen:dbM.serverTimestamp()
  });

  dbM.onValue(connected,async snap=>{
   if(snap.val()!==true){
    if(heartbeatTimer){
     clearInterval(heartbeatTimer);
     heartbeatTimer=null;
    }
    return;
   }

   try{
    if(heartbeatTimer)clearInterval(heartbeatTimer);

    await dbM.set(memberRef,{
     deviceId,
     joinToken,
     createdAt:dbM.serverTimestamp()
    });

    await dbM.onDisconnect(memberRef).remove();
    await dbM.onDisconnect(statusRef).remove();

    await dbM.set(metaRef,{
     name:'Receiver '+deviceId.slice(0,6),
     createdAt:dbM.serverTimestamp()
    });

    await heartbeat();
    heartbeatTimer=setInterval(()=>heartbeat().catch(()=>{}),20000);

    if(!listenersAttached){
     listenersAttached=true;

     dbM.onValue(
      dbM.ref(db,`rooms/${roomId}/soundLibrary`),
      syncCatalog,
      e=>console.warn('Maymer NFC sound library:',e)
     );

     dbM.onValue(commandRef,s=>{
      if(s.exists()){
       const c=s.val()||{};
       play(c.id,c);
      }
     },e=>console.warn('Maymer NFC commands:',e));
    }
   }catch(e){
    console.warn('Maymer NFC presence setup failed',e);
   }
  });
 }catch(e){
  console.warn('Maymer NFC receiver connection failed',e);
 }
}
if('wakeLock' in navigator){const holdScreen=async()=>{if(document.visibilityState!=='visible'||wakeLock)return;try{wakeLock=await navigator.wakeLock.request('screen');wakeLock.addEventListener('release',()=>{wakeLock=null})}catch{}};holdScreen();document.addEventListener('visibilitychange',()=>{if(!wakeLock)holdScreen()})}
start();
