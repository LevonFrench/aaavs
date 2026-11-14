// Optional public-client PKCE adapter. Tokens never leave this loopback server.
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,rm,lstat,open} from 'node:fs/promises';
import {dirname} from 'node:path';
export const verifier=()=>randomBytes(32).toString('base64url');
export const challenge=value=>createHash('sha256').update(value).digest('base64url');
const scopes='user-read-currently-playing user-read-playback-state';
export const privatePath=pathname=>pathname.split(/[\\/]/).some(part=>part.startsWith('.')||['show-assets-private','lyrics','mp3','music-folders.json'].includes(part.toLowerCase()));
export function createSpotifyHandler({file,origin,fetchImpl=fetch,now=Date.now}) {
 let tokens=null,pending=null,loaded=false,loading=null,inflight=null,cached=null,nextPoll=0;
 const send=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(body));};
 const read=async()=>{if(loaded)return;if(!loading)loading=(async()=>{try{await safe();const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)return;const v=JSON.parse(await readFile(file,'utf8'));if(typeof v.clientId==='string'&&typeof v.access_token==='string'&&typeof v.refresh_token==='string'&&Number.isFinite(v.expiresAt))tokens=v;}catch{}finally{loaded=true;}})();await loading;};
 const safe=async()=>{for(let path=file;path!==dirname(path);path=dirname(path)){try{const info=await lstat(path);if(info.isSymbolicLink()||info.isFile()&&info.nlink!==1)throw Error('private path');}catch(error){if(error.code!=='ENOENT')throw error;}}};
 const save=async()=>{await safe();await mkdir(dirname(file),{recursive:true,mode:0o700});const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';try{const handle=await open(temp,'wx',0o600);try{await handle.writeFile(JSON.stringify(tokens));await handle.sync();}finally{await handle.close();}for(let attempt=0;;attempt++){try{await rename(temp,file);break;}catch(error){if(error.code!=='EPERM'||attempt>=4)throw error;await new Promise(resolve=>setTimeout(resolve,25*(attempt+1)));}}}finally{await rm(temp,{force:true});}};
 const tokenRequest=async params=>{const response=await fetchImpl('https://accounts.spotify.com/api/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params),signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('authorization');const body=await response.json();if(typeof body.access_token!=='string'||!Number.isFinite(body.expires_in))throw Error('authorization');return body;};
 const refresh=async()=>{const before=tokens;if(!before||before.expiresAt>now()+30000)return;const body=await tokenRequest({grant_type:'refresh_token',refresh_token:before.refresh_token,client_id:before.clientId});if(tokens!==before)return;tokens={clientId:before.clientId,access_token:body.access_token,refresh_token:typeof body.refresh_token==='string'?body.refresh_token:before.refresh_token,expiresAt:now()+Number(body.expires_in)*1000};await save();};
 const poll=async live=>{
  if(now()<nextPoll)return cached;
  if(inflight)return inflight;
  inflight=(async()=>{await refresh();if(!tokens)return null;const current=tokens;let response=await fetchImpl('https://api.spotify.com/v1/me/player/currently-playing',{headers:{Authorization:'Bearer '+tokens.access_token},signal:AbortSignal.timeout(15000)});
   if(tokens!==current)return null;
   if(response.status===401){tokens.expiresAt=0;await refresh();response=await fetchImpl('https://api.spotify.com/v1/me/player/currently-playing',{headers:{Authorization:'Bearer '+tokens.access_token},signal:AbortSignal.timeout(15000)});}
   if(response.status===429){nextPoll=now()+Math.max(3000,(Number(response.headers.get('retry-after'))||30)*1000);return cached;}
   if(response.status===204){cached=null;nextPoll=now()+15000;return null;}
   if(!response.ok)throw Error('now-playing');
   const b=await response.json(),i=b.item;
   // Explicit allowlist: OAuth responses, headers and arbitrary upstream fields can never be returned.
   const text=v=>typeof v==='string'?v.slice(0,200):'';
   cached=i?.type==='track'&&typeof i.id==='string'?{item:{type:'track',id:text(i.id),name:text(i.name),duration_ms:Number.isFinite(i.duration_ms)?i.duration_ms:0,artists:Array.isArray(i.artists)?i.artists.slice(0,20).map(a=>({name:text(a?.name)})):[],album:{name:text(i.album?.name)}},is_playing:b.is_playing===true,progress_ms:Number.isFinite(b.progress_ms)?b.progress_ms:0,observedAt:now()}:null;
   nextPoll=now()+(live&&cached?.is_playing?3000:15000);return cached;
  })().finally(()=>{inflight=null;});return inflight;
 };
 return async(req,res)=>{
  const expected=origin(),url=new URL(req.url??'/',expected),callback=url.pathname==='/spotify-callback';
  if(!callback&&url.pathname!=='/spotify-connected'&&!url.pathname.startsWith('/api/aaavs/spotify/'))return false;
  // Host guards DNS rebinding; browser mutations also require same-origin JSON POST.
  if(req.headers.host!==new URL(expected).host||(!callback&&req.headers.origin&&req.headers.origin!==expected)){send(res,403,{error:'Use the loopback Player address.'});return true;}
  if(url.pathname==='/spotify-connected'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"});res.end('<!doctype html><title>Connection complete</title><body style="font:18px sans-serif;background:#171717;color:#eee;padding:2rem">Connection complete. Close this window and return to the Player.</body>');return true;}
  try{
   await read();
   if(callback){
    if(req.method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
    const state=url.searchParams.get('state')??'',code=url.searchParams.get('code');
    if(!pending||pending.expires<now()||!code||Buffer.byteLength(state)!==Buffer.byteLength(pending.state)||!timingSafeEqual(Buffer.from(state),Buffer.from(pending.state))){send(res,400,{error:'Connection expired or refused. Try Connect Spotify again.'});return true;}
    const flow=pending;pending=null;
    const body=await tokenRequest({grant_type:'authorization_code',code,redirect_uri:expected+'/spotify-callback',client_id:flow.clientId,code_verifier:flow.verifier});
    if(typeof body.refresh_token!=='string')throw Error('authorization');
    tokens={clientId:flow.clientId,access_token:body.access_token,refresh_token:body.refresh_token,expiresAt:now()+Number(body.expires_in)*1000};await save();cached=null;nextPoll=0;
    // Immediately remove the authorization code from the browser's address. No scripts or external resources.
    res.writeHead(303,{Location:'/spotify-connected','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end();return true;
   }
   const op=url.pathname.split('/').at(-1);
   if(op==='status'&&req.method==='GET'){send(res,200,{connected:!!tokens,redirectUri:expected+'/spotify-callback'});return true;}
   if(op==='now-playing'&&req.method==='GET'){send(res,200,{connected:!!tokens,track:tokens?await poll(url.searchParams.get('live')==='1'):null});return true;}
   if(req.method!=='POST'||req.headers.origin!==expected||!String(req.headers['content-type']).startsWith('application/json')){send(res,403,{error:'Same-origin JSON POST required.'});return true;}
   let body;try{let raw='';for await(const chunk of req.iterator({destroyOnReturn:false})){raw+=chunk;if(Buffer.byteLength(raw)>1024){req.resume();throw Error('request');}}body=JSON.parse(raw||'{}');if(!body||typeof body!=='object'||Array.isArray(body))throw Error('request');}catch{send(res,400,{error:'Invalid request body.'});return true;}
   if(op==='connect'){
    if(typeof body.clientId!=='string'||! /^[a-f0-9]{32}$/i.test(body.clientId)){send(res,400,{error:'Enter your Spotify developer Client ID (32 hex characters).'});return true;}
    pending={clientId:body.clientId,verifier:verifier(),state:verifier(),expires:now()+600000};
    const params=new URLSearchParams({client_id:pending.clientId,response_type:'code',redirect_uri:expected+'/spotify-callback',scope:scopes,state:pending.state,code_challenge_method:'S256',code_challenge:challenge(pending.verifier)});
    send(res,200,{authorizeUrl:'https://accounts.spotify.com/authorize?'+params});return true;
   }
   if(op==='disconnect'){tokens=null;pending=null;cached=null;nextPoll=0;await safe();await rm(file,{force:true});send(res,200,{connected:false});return true;}
   send(res,404,{error:'Unknown operation'});
  }catch{nextPoll=now()+15000;send(res,502,{error:'Connection unavailable. Check your developer app redirect address or reconnect.'});}
  return true;
 };
}
