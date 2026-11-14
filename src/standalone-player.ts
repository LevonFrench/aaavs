import { installCreditsUI } from './credits-ui.ts';
import { TITLE_STYLES,titleStyleSetting,setTitleStyle } from './type-fx/cards.ts';
import { sectionCueSetting, setSectionCueSetting } from './song-section-cues.ts';
import { CaptureClock, LiveCapture, LIVE_HINT, latencyEstimate, syncOffset } from './live-capture.ts';
import { NowPlayingPublisher, parseNowPlaying, parseLocalNowPlaying } from './spotify-now-playing.ts';
import { AUDIO_DURATION_MAX, BEATS_FROM_FADE, FADE_FROM_BEATS } from './mpc-contract.ts';
import { loadPrefs, parseDisplayPrefs, prefsToWire, savePrefs, type DisplayPrefs } from './mpc-display.ts';
import { freshSettings, type SetupSettings } from './mpc-setups.ts';
import { TRANSITIONS } from './mpc-transition.ts';
import { contentId, decodeToSource, MAX_DECODE_SECONDS } from './song-map/decode.ts';
import { createHostSongMap, httpLibraryCall } from './song-map/host.ts';
import { createHostShowPacks, httpPackSource } from './show/pack-host.ts';
import { createHostTrackStore } from './show/track-host.ts';
import { FETCH_LYRICS_KEY, OVERLAY_LYRICS_KEY, lyricOption, setLyricOption, lookupTrackLyrics, readLyricOffset, setLyricOffset, lyricOffset } from './lyrics-online.ts';
import { createTagReader, fetchSidecarLyrics } from './track-tags/client.ts';
import { parseLrc } from './track-tags/lrc.ts';
import { MusicBrowser, shuffled, type MusicFolder, type MusicTrack } from './music-browser.ts';
import { LIVE_PRESET_EVENT, openStudio, studioHandoffUrl, type LivePreset } from './studio-handoff.ts';

interface PcmPacket { epoch:number; time:number; sampleRate:number; samples:number; pcm:ArrayBuffer; discontinuity?:boolean }
interface AudioFrame { time:number; sampleRate:number; samples:number; pcm:Float32Array }
type Message = Record<string, unknown>;

/** Keeps source-time packets bounded and rejects frames from a previous file/seek. */
export class PlayerPcmQueue {
  private frames: AudioFrame[] = [];
  private epoch = 0;
  private contextOrigin = 0;
  private mediaOrigin = 0;
  private gap = true;
  reset(epoch:number, contextTime:number, mediaTime:number):void {
    this.epoch=epoch; this.contextOrigin=contextTime; this.mediaOrigin=mediaTime;
    this.frames=[]; this.gap=true;
  }
  push(packet:PcmPacket):void {
    if (packet.epoch!==this.epoch || !(packet.pcm instanceof ArrayBuffer) || packet.pcm.byteLength!==4608
      || !Number.isFinite(packet.time) || !Number.isInteger(packet.sampleRate) || packet.sampleRate<8000 || packet.sampleRate>384000
      || !Number.isInteger(packet.samples) || packet.samples<1 || packet.samples>576) return;
    const time=this.mediaOrigin+packet.time-this.contextOrigin;
    if(time<0 || !Number.isFinite(time))return;
    const previous=this.frames.at(-1);
    if(previous && time<=previous.time)return;
    // A clamped Float32Array copy (the worklet recycles the packet's buffer). Performance phase 2: the host takes typed PCM as is; a
    // number[] here cost about 30 times more main-thread time per packet (Array.from here, Float32Array.from in the host).
    const src=new Float32Array(packet.pcm),pcm=new Float32Array(1152);
    for(let i=0;i<1152;i++){const v=src[i]!;pcm[i]=v===v&&v!==Infinity&&v!==-Infinity?(v>1?1:v<-1?-1:v):0;}
    this.frames.push({time,sampleRate:packet.sampleRate,samples:packet.samples,pcm});
    this.gap ||= packet.discontinuity===true;
    if(this.frames.length>64){this.frames.shift();this.gap=true;}
  }
  take(position:number,maxAge=.25):{frames:AudioFrame[];discontinuity:boolean;pcm:Float32Array} {
    const ready:AudioFrame[]=[];
    while(this.frames.length && this.frames[0]!.time<=position){
      const frame=this.frames.shift()!;
      if(position-frame.time<maxAge)ready.push(frame);else this.gap=true;
    }
    const discontinuity=this.gap;this.gap=false;
    return {frames:ready,discontinuity,pcm:ready.at(-1)?.pcm??new Float32Array(1152)};
  }
}

/** Keys the library server persists (contract 2.3.6). Display preferences are device-local and never among them. */
const SETTINGS_KEYS=['enabled','bars','shuffle','minimumRating','transition','beats','durationMs','keepOld','manualFade','autoFade'] as const;
const FADE_KEYS=['fadeTiming','fadeRandomSet','fadeAnchor','queueQuantize'] as const;
const DISPLAY_KEYS=['quality','avsResolution','pixelArt','showFps','timingOverlay','framePacing'] as const;
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function storedPrefs():DisplayPrefs { try{return loadPrefs();}catch{return parseDisplayPrefs({});} }

interface BridgeActions {
  library(value:Message):Promise<Message>;
  playPause():void;
  fullscreen():void;
  options():void;
  notice(text:string):void;
  settings(value:SetupSettings,prefs:DisplayPrefs):void;
  /** A host panel (Preset Manager or Setup Builder) is about to open: page panels close so only one panel shows at a time. */
  panelOpening?():void;
  /** The host panel changed (0 none, 1 Preset Manager, 2 Setup Builder): the toolbar shows which one is open. */
  panelChanged?(panel:number):void;
}
/** Native protocol adapter; the visualizer and all preset rules remain in mpc-host. */
export class StandaloneBridge {
  private listeners = new Set<(event:MessageEvent)=>void>();
  private requests:Promise<void> = Promise.resolve();
  ready=false;
  panel=0;
  settings:SetupSettings={...freshSettings};
  /** Device-local display preferences (contract C-14); persisted by the Player, sent to the page as wire integers. */
  prefs:DisplayPrefs=storedPrefs();
  constructor(private actions:BridgeActions) {}
  addEventListener(type:'message',listener:(event:MessageEvent)=>void):void { if(type==='message')this.listeners.add(listener); }
  emit(data:Message):void {
    if(data.type==='settings'){
      // The fade fields are a full-state snapshot (absent means default); the legacy ten merge as before.
      const next:Record<string,unknown>={...this.settings};
      for(const key of FADE_KEYS)delete next[key];
      for(const key of [...SETTINGS_KEYS,...FADE_KEYS])if(data[key]!==undefined)next[key]=data[key];
      this.settings=next as unknown as SetupSettings;
      if(DISPLAY_KEYS.some(key=>data[key]!==undefined))this.prefs=parseDisplayPrefs(data,this.prefs);
      this.actions.settings(this.settings,this.prefs);
    }
    for(const listener of this.listeners)listener(new MessageEvent('message',{data}));
  }
  /** Library `configure` payload: settings only, with `fadeTiming` authoritative and `beats` always its legacy projection (C-03). */
  private payload(patch:Partial<SetupSettings>):Message {
    const merged:Record<string,unknown>={...this.settings,...patch};
    if(typeof patch.fadeTiming==='number')merged.beats=BEATS_FROM_FADE[patch.fadeTiming]??0;
    else if(typeof patch.beats==='number')merged.fadeTiming=FADE_FROM_BEATS[patch.beats]??0;
    const out:Record<string,unknown>={};
    for(const key of [...SETTINGS_KEYS,...FADE_KEYS])if(merged[key]!==undefined)out[key]=merged[key];
    return out;
  }
  configure(patch:Partial<SetupSettings>):void { this.library(()=>({op:'configure',settings:this.payload(patch)})); }
  toggle(key:'shuffle'|'enabled'):void {this.library(()=>({op:'configure',settings:this.payload({[key]:!this.settings[key]})}));}
  /** Apply a page-to-host `display:` patch as native does: clamp, persist, and re-send the settings snapshot. */
  private display(value:unknown):void {
    if(!isRecord(value))return;
    this.prefs=parseDisplayPrefs(value,this.prefs);
    try{savePrefs(this.prefs);}catch{/* storage may be unavailable; the choice still applies for this session */}
    this.emit({type:'settings',...this.settings,...prefsToWire(this.prefs)});
  }
  private library(value:Message|(()=>Message)):void {
    this.requests=this.requests.then(async()=>{
      const request=typeof value==='function'?value():value;
      try{const response=await this.actions.library(request);this.emit(response.type==='settings'?{...response,...prefsToWire(this.prefs)}:response);if(response.type==='library-error'){this.actions.notice(String(response.message));this.actions.settings(this.settings,this.prefs);}}
      catch(error){this.emit({type:'library-error',operation:request.op,message:String(error)});this.actions.notice(String(error));this.actions.settings(this.settings,this.prefs);}
    });
  }
  postMessage(message:string):void {
    if(message.startsWith('library:')){
      try{const value:unknown=JSON.parse(message.slice(8));if(value&&typeof value==='object'&&!Array.isArray(value))this.library(value as Message);}
      catch(error){this.actions.notice(String(error));}return;
    }
    if(message.startsWith('panel-state:')){this.panel=Number(message.slice(12))||0;this.actions.panelChanged?.(this.panel);return;}
    if(message.startsWith('display:')){
      if(message.length>512)return;
      try{this.display(JSON.parse(message.slice(8)));}catch{/* malformed patches are ignored, as native ignores them */}
      return;
    }
    switch(message){
      case 'host-ready':{
        const firstReady=!this.ready;this.ready=true;
        // Toolbar requests can precede the shared host's listener during the dynamic import.
        if(firstReady&&(this.panel===1||this.panel===2))this.emit({type:'panel',panel:this.panel});
        this.library({op:'load-settings'});break;
      }
      case 'show-manager':this.panel=this.panel===1?0:1;if(this.panel)this.actions.panelOpening?.();this.emit({type:'panel',panel:this.panel});this.actions.panelChanged?.(this.panel);break;
      case 'show-setups':this.panel=this.panel===2?0:2;if(this.panel)this.actions.panelOpening?.();this.emit({type:'panel',panel:this.panel});this.actions.panelChanged?.(this.panel);break;
      // a page panel (Music) is opening: close the host panel the way its own Close button does
      case 'hide-panels':if(this.panel){this.panel=0;this.emit({type:'panel',panel:0});this.actions.panelChanged?.(0);}break;
      case 'panel-close':this.panel=0;this.actions.panelChanged?.(0);break;
      case 'play-folder':this.emit({type:'play-folder'});break;
      case 'rate-up':this.emit({type:'rate',delta:1});break;
      case 'rate-down':this.emit({type:'rate',delta:-1});break;
      case 'mark-not-working':this.emit({type:'not-working'});break;
      case 'play-pause':this.actions.playPause();break;
      case 'fullscreen':this.actions.fullscreen();break;
      case 'options':this.actions.options();break;
      case 'bootstrap-error':this.actions.notice('Preset collection unavailable. Check the local server and reload.');break;
    }
  }
}

/** The same page on the 127.0.0.1 origin when `href` is on `localhost` (some features, such as the Spotify callback and the library server, need that origin); null for any other host. */
export function loopbackUrl(href:string):string|null {
  try{const url=new URL(href);if(url.hostname!=='localhost')return null;url.hostname='127.0.0.1';return url.href;}catch{return null;}
}

export async function startStandalonePlayer():Promise<void> {
  // First of all: move to the loopback address before anything else starts.
  if(typeof location!=='undefined'){const loopback=loopbackUrl(location.href);if(loopback){location.replace(loopback);return;}}
  installCreditsUI();
  const element=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
  const audio=element<HTMLAudioElement>('player-audio'), file=element<HTMLInputElement>('player-file');
  const seek=element<HTMLInputElement>('player-seek'), volume=element<HTMLInputElement>('player-volume');
  const play=element<HTMLButtonElement>('player-play'), options=element<HTMLDialogElement>('player-options');
  const note=element<HTMLElement>('player-notice'), name=element<HTMLElement>('player-track'), clock=element<HTMLElement>('player-clock');
  const queue=new PlayerPcmQueue();
  let context:AudioContext|null=null, node:AudioWorkletNode|null=null, gain:GainNode|null=null, fileSource:MediaElementAudioSourceNode|null=null;
  let live=false,liveStarting=false,offsetMs=0,captureLatencyMs=0,spotifyTimer=0,spotifyConnected=false,spotifyGeneration=0;
  const captureClock=new CaptureClock();
  const capture=new LiveCapture(()=>stopLive());
  let graph:Promise<void>|null=null, objectUrl:string|null=null, epoch=0, active=false, disposed=false, ticker=0, playIntent=0;
  const optional=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T|null;
  const settingsFields=['enabled','bars','shuffle','minimumRating','transition','durationMs','keepOld','manualFade','autoFade','fadeTiming','fadeAnchor','queueQuantize'] as const;
  const displayFields=DISPLAY_KEYS;
  // The status bar also describes the control under the pointer or with keyboard focus; the last status returns on leaving it.
  let statusText=note.textContent??'',hinting=false;
  const notice=(text:string)=>{statusText=text;if(!hinting)note.textContent=text;};
  const hintOf=(target:EventTarget|null):string=>{const control=target instanceof Element?target.closest('button,input,select,a'):null;if(!control)return '';return control.getAttribute('data-hint')??control.getAttribute('title')??control.getAttribute('aria-label')??control.textContent?.trim()??'';};
  const showHint=(event:Event)=>{const text=hintOf(event.target);if(text){hinting=true;note.textContent=text;}else if(hinting){hinting=false;note.textContent=statusText;}};
  const clearHint=()=>{if(hinting){hinting=false;note.textContent=statusText;}};
  const transportBar=document.getElementById('transport');
  transportBar?.addEventListener('pointerover',showHint);transportBar?.addEventListener('focusin',showHint);
  transportBar?.addEventListener('pointerleave',clearHint);transportBar?.addEventListener('focusout',clearHint);
  const fullscreen=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch(error){notice(String(error));}};
  const bridge=new StandaloneBridge({
    async library(value){
      const response=await fetch('/api/aaavs/library',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value),signal:AbortSignal.timeout(15000)});
      const result:unknown=await response.json();
      if(!result||typeof result!=='object'||Array.isArray(result)||typeof (result as Message).type!=='string')throw Error(`Library server returned an invalid response (${response.status}).`);
      if(!response.ok&&(result as Message).type!=='library-error')throw Error(`Library request failed (${response.status}).`);
      return result as Message;
    },
    playPause:()=>void togglePlayback(),fullscreen:()=>void fullscreen(),options:()=>{if(!options.open)options.showModal();},notice,
    panelOpening:()=>musicBrowser?.show(false),
    // an open panel lights its toolbar button like a pressed toggle (the same blue as Shuffle on)
    panelChanged:(panel)=>{optional('player-manager')?.setAttribute('aria-pressed',String(panel===1));optional('player-setups')?.setAttribute('aria-pressed',String(panel===2));},
    settings(value,prefs){
      const fadeTiming=Number.isInteger(value.fadeTiming)?value.fadeTiming!:(FADE_FROM_BEATS[value.beats]??0);
      const shown:Record<string,unknown>={...value,fadeTiming,fadeAnchor:value.fadeAnchor??0,queueQuantize:value.queueQuantize??0};
      for(const key of settingsFields){const input=optional<HTMLInputElement|HTMLSelectElement>(`setting-${key}`);if(!input)continue;
        if(input instanceof HTMLInputElement&&input.type==='checkbox')input.checked=shown[key]===true;else input.value=String(shown[key]);}
      // Random timing mask: one checkbox per concrete duration, meaningful only while Random is selected.
      const mask=Number.isInteger(value.fadeRandomSet)?value.fadeRandomSet!:31;
      for(let bit=0;bit<5;bit++){const box=optional<HTMLInputElement>(`setting-fadeSet${bit}`);if(!box)continue;box.checked=((mask>>bit)&1)===1;box.disabled=fadeTiming!==6;}
      const wire:Record<string,number>=prefsToWire(prefs);
      for(const key of displayFields){const input=optional<HTMLSelectElement>(`setting-${key}`);if(input)input.value=String(wire[key]);}
      element<HTMLButtonElement>('player-shuffle').setAttribute('aria-pressed',String(value.shuffle));
      element<HTMLButtonElement>('player-auto').setAttribute('aria-pressed',String(value.enabled));
    },
  });
  (window as unknown as {aaavsBridge:StandaloneBridge}).aaavsBridge=bridge;
  // The song map: a background scan of each opened file, shared with the host and shows through window.aaavsSongMap.
  const songMap=createHostSongMap({call:httpLibraryCall(),now:()=>performance.now()});
  (window as unknown as {aaavsSongMap:unknown}).aaavsSongMap=songMap;
  // The private show asset pack named by the device-local setting (none by default), read through the library server.
  (window as unknown as {aaavsShowPacks:unknown}).aaavsShowPacks=createHostShowPacks({source:id=>httpPackSource(id)});
  // What is playing (docs/TRACK-INFO.md): each opened file's tags, read in a worker, and a sidecar .lrc; in memory only, never persisted.
  const tracks=createHostTrackStore();
  (window as unknown as {aaavsTracks:unknown}).aaavsTracks=tracks;
  const spotify=new NowPlayingPublisher(tracks);
  const capturePosition=()=>captureClock.at(context?.currentTime??0,offsetMs);
  const spotifyStatus=optional('player-spotify-status');
  const redirectNote=optional('player-spotify-redirect');
  if(redirectNote&&typeof location!=='undefined')redirectNote.textContent=`Register redirect: http://127.0.0.1:${location.port||'80'}/spotify-callback. Use the Player at this same loopback address.`;
  async function pollSpotify():Promise<void>{
    const generation=spotifyGeneration;
    try{
      const localResponse=await fetch(`/api/aaavs/local-now-playing?live=${live?1:0}`,{signal:AbortSignal.timeout(5000)}).catch(()=>null);
      const localBody=localResponse?.ok?await localResponse.json() as {track:unknown}:null;
      const localTrack=parseLocalNowPlaying(localBody?.track);
      const response=localTrack?null:await fetch(`/api/aaavs/spotify/now-playing?live=${live?1:0}`,{signal:AbortSignal.timeout(20000)});
      if(response&&!response.ok)throw Error('unavailable');
      const body=response?await response.json() as {connected:boolean;track:unknown}:{connected:false,track:null};
      if(disposed||generation!==spotifyGeneration)return;
      spotifyConnected=body.connected===true;
      if(spotifyStatus)spotifyStatus.textContent=localTrack?'Local Spotify metadata active. Online lyrics follow this track when enabled.':spotifyConnected?'Connected. Metadata follows now-playing while Live input is active.':'Windows uses local Spotify metadata while Live input is active. Optional API connection: enter your developer Client ID, then Connect Spotify.';
      if(live){
        const value=body.track as {observedAt?:number}|null,track=localTrack??parseNowPlaying(body.track,value?.observedAt??Date.now());
        if(track?.playing)track.progress=Math.min(track.duration,track.progress+Math.max(0,Math.min(30,(Date.now()-track.observedAt)/1000)));
        const changed=spotify.publish(track,capturePosition(),captureLatencyMs,offsetMs);
        if(changed){lyricAbort?.abort();currentTrackToken=spotify.token;lyricReady=currentTrackToken;lyricAttempt=0;void fetchPlayingLyrics();}
        if(!track)name.textContent='Live input';
      }
    }catch{if(spotifyStatus)spotifyStatus.textContent='Metadata unavailable. Live audio continues. Check the local server or reconnect.';}
    finally{if(!disposed&&generation===spotifyGeneration)spotifyTimer=window.setTimeout(()=>void pollSpotify(),live?3000:15000);}
  }
  function refreshSpotify():void{spotifyGeneration++;window.clearTimeout(spotifyTimer);void pollSpotify();}
  optional('player-spotify-connect')?.addEventListener('click',()=>{
    const clientId=optional<HTMLInputElement>('player-spotify-client')?.value.trim()??'';
    const popup=window.open('about:blank','aaavs-connect');
    void fetch('/api/aaavs/spotify/connect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId}),signal:AbortSignal.timeout(15000)}).then(async response=>{
      const body=await response.json() as {authorizeUrl?:string;error?:string};
      if(!response.ok||!body.authorizeUrl){popup?.close();notice(body.error??'Could not connect.');return;}
      if(popup)popup.location.replace(body.authorizeUrl);else notice('Allow the connection window, then press Connect Spotify again.');
      refreshSpotify();
    }).catch(()=>{popup?.close();notice('Connection unavailable.');});
  });
  optional('player-spotify-disconnect')?.addEventListener('click',()=>{void fetch('/api/aaavs/spotify/disconnect',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(()=>{spotify.reset();if(live){tracks.clear();name.textContent='Live input';}refreshSpotify();});});
  const syncInput=optional<HTMLInputElement>('player-sync-offset');
  try{offsetMs=syncOffset(Number(localStorage.getItem('aaavs.live.syncOffset')??0));}catch{}
  if(syncInput){syncInput.value=String(offsetMs);syncInput.addEventListener('change',()=>{offsetMs=syncOffset(Number(syncInput.value));syncInput.value=String(offsetMs);if(tracks.playback)tracks.playback.offset=(offsetMs-captureLatencyMs)/1000;try{localStorage.setItem('aaavs.live.syncOffset',String(offsetMs));}catch{}});}
  const sectionCuesInput=optional<HTMLInputElement>('player-section-cues');
  if(sectionCuesInput){sectionCuesInput.checked=sectionCueSetting();sectionCuesInput.addEventListener('change',()=>setSectionCueSetting(sectionCuesInput.checked));}
  const lyricOffsetInput=optional<HTMLInputElement>('player-lyric-offset');
  if(lyricOffsetInput){lyricOffsetInput.value=String(readLyricOffset());lyricOffsetInput.addEventListener('change',()=>{const value=lyricOffset(Number(lyricOffsetInput.value));lyricOffsetInput.value=String(value);setLyricOffset(value);});}
  function stopLive():void {
    if(!live&&!liveStarting)return;
    live=false;liveStarting=false;playIntent++;capture.stop();reset(false);songMap?.reset();spotify.reset();tracks.clear();
    seek.disabled=!audio.src||!Number.isFinite(audio.duration);play.disabled=false;play.textContent='Play';volume.disabled=false;
    if(gain)gain.gain.value=Number(volume.value);fileSource?.disconnect();fileSource?.connect(node!);
    optional('player-live')?.setAttribute('aria-pressed','false');name.textContent='Live input stopped';notice('Live input stopped.');refreshSpotify();
  }
  async function startLive():Promise<void>{
    if(live||liveStarting){stopLive();return;}
    if(!navigator.mediaDevices?.getDisplayMedia){notice(LIVE_HINT);return;}
    try{if(localStorage.getItem('aaavs.live.hint')!=='1'){window.alert(LIVE_HINT);localStorage.setItem('aaavs.live.hint','1');}}catch{notice(LIVE_HINT);}
    liveStarting=true;const intent=++playIntent;
    try{
      await ensureGraph();await context!.resume();if(intent!==playIntent||disposed)return;
      const started=await capture.start(context!,node!);if(!started||intent!==playIntent||disposed)return;
      live=true;liveStarting=false;audio.pause();fileSource?.disconnect();gain!.gain.value=0;fileToken++;lyricAbort?.abort();lyricReady=0;
      musicIndex=-1;localFile=null;audio.removeAttribute('src');audio.load();if(objectUrl){URL.revokeObjectURL(objectUrl);objectUrl=null;}songMap?.reset();spotify.reset();currentTrackToken=tracks.open(null);
      captureClock.start(context!.currentTime);reset(true);seek.disabled=true;play.disabled=true;play.textContent='LIVE';volume.disabled=true;
      optional('player-live')?.setAttribute('aria-pressed','true');name.textContent='Live input';
      const estimate=latencyEstimate(context!);captureLatencyMs=estimate.totalMs;
      const latency=optional('player-live-latency');if(latency)latency.textContent=`Estimated audio components: ${estimate.totalMs.toFixed(1)} ms (base ${estimate.baseMs.toFixed(1)}, output ${estimate.outputMs.toFixed(1)}, PCM ${estimate.bufferMs.toFixed(1)}). Excludes capture and display delay.`;
      notice('LIVE · Stop ends capture. Audio remains controlled by its original app.');refreshSpotify();
    }catch{if(intent===playIntent){capture.stop();liveStarting=false;notice('Live input unavailable or cancelled. '+LIVE_HINT);}}
  }
  optional('player-live')?.addEventListener('click',()=>void startLive());
  const tagReader=createTagReader(()=>new Worker(new URL('./track-tags.worker.js',import.meta.url),{type:'module'}));
  tracks.onChange(track=>{if(!track.title)return;const at=musicIndex>=0&&musicQueue.length?`${musicIndex+1}/${musicQueue.length} \u00b7 `:'';name.textContent=at+(track.artist?`${track.artist} \u2014 ${track.title}`:track.title);});
  /** Tags of the opened file, then its sidecar lyrics: one picked with it, else the library server's lyrics directory. */
  let lyricAbort:AbortController|null=null, lyricReady=0, lyricAttempt=0, lyricPending=0;
  async function fetchPlayingLyrics():Promise<void>{
    if((!live&&audio.paused)||lyricReady!==currentTrackToken||lyricAttempt===currentTrackToken||lyricPending===currentTrackToken||!lyricOption(FETCH_LYRICS_KEY)||tracks.track.syncedLyrics||tracks.track.lyrics)return;
    const token=currentTrackToken;lyricPending=token;lyricAbort?.abort();lyricAbort=new AbortController();
    try {
    const text=await lookupTrackLyrics({...tracks.track,duration:tracks.track.duration??(Number.isFinite(audio.duration)?audio.duration:null)},true,lyricAbort.signal,globalThis.fetch.bind(globalThis),live);
    if(token===currentTrackToken)lyricAttempt=token;
    if(text&&token===currentTrackToken&&lyricOption(FETCH_LYRICS_KEY)){const parsed=parseLrc(text);tracks.setSidecar(token,parsed?{syncedLyrics:parsed.lines,lyrics:parsed.text}:{lyrics:text});}
    }catch(error){if(token===currentTrackToken&&!lyricAbort?.signal.aborted){notice('Lyrics temporarily unavailable; retrying.');window.setTimeout(()=>{if(!disposed&&token===currentTrackToken)void fetchPlayingLyrics();},5000);}}finally{if(lyricPending===token)lyricPending=0;}
  }
  let currentTrackToken=0;
  async function readTrack(selected:File,lrc:File|null,token:number):Promise<void> {
    const reply=await tagReader.read(selected);
    if(reply)tracks.setTags(token,reply.fields);
    const text=lrc?await lrc.slice(0,512*1024).text().catch(()=>null):await fetchSidecarLyrics(selected.name);
    if(token!==currentTrackToken)return;
    lyricReady=token;
    if(!text){void fetchPlayingLyrics();return;}
    const parsed=parseLrc(text);
    tracks.setSidecar(token,parsed?{syncedLyrics:parsed.lines,lyrics:parsed.text}:{lyrics:text});
  }
  let fileToken=0;
  /** Cache lookup by content hash, then decode and scan on a miss. Never blocks playback; a superseded file is abandoned. */
  async function startSongMap(read:()=>Promise<ArrayBuffer>,token:number):Promise<void> {
    if(!songMap)return;
    const generation=songMap.hold();
    try{
      const duration=await new Promise<number>(resolve=>{
        if(audio.readyState>=1)resolve(audio.duration);
        else{const done=()=>resolve(audio.duration);audio.addEventListener('loadedmetadata',done,{once:true});audio.addEventListener('error',done,{once:true});}
      });
      if(token!==fileToken)return;
      if(!Number.isFinite(duration)||duration>MAX_DECODE_SECONDS){songMap.release(generation,'File too long or unreadable for the browser decoder; live map only');return;}
      const bytes=await read();
      if(token!==fileToken)return;
      const id=await contentId(bytes);
      if(token!==fileToken)return;
      await songMap.openTrack({id,source:()=>decodeToSource(bytes),playhead:()=>audio.currentTime});
    }catch(error){if(token===fileToken)songMap.release(generation,String(error));}
  }
  function reset(running:boolean):void {
    active=running;epoch++;
    queue.reset(epoch,live?captureClock.origin:context?.currentTime??0,live?0:Number.isFinite(audio.currentTime)?audio.currentTime:0);
    node?.port.postMessage({type:'reset',epoch,active:running});
  }
  async function ensureGraph():Promise<void> {
    if(graph)return graph;
    graph=(async()=>{
      context=new AudioContext({latencyHint:'interactive'});
      await context.audioWorklet.addModule(new URL('./player-pcm.worklet.js',import.meta.url));
      if(disposed){await context.close();return;}
      node=new AudioWorkletNode(context,'aaavs-player-pcm',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2],channelCount:2,channelCountMode:'explicit'});
      node.port.onmessage=({data})=>{
        if(data?.type!=='pcm'||!(data.pcm instanceof ArrayBuffer))return;
        if(active&&!disposed)queue.push(data as PcmPacket);
        node?.port.postMessage({type:'recycle',pcm:data.pcm},[data.pcm]);
      };
      gain=context.createGain();gain.gain.value=Number(volume.value);
      // Creating the source reroutes media playback. There is one output path,
      // through the tap and gain, with no second direct-to-destination connection.
      fileSource=context.createMediaElementSource(audio);fileSource.connect(node).connect(gain).connect(context.destination);
    })().catch(error=>{graph=null;if(context)void context.close();context=null;notice(`Audio input unavailable: ${String(error)}`);throw error;});
    return graph;
  }
  async function togglePlayback():Promise<void> {
    if(live||liveStarting){notice('LIVE · use Stop to end capture.');return;}
    const intent=++playIntent;
    if(!audio.src){file.click();return;}
    if(!audio.paused){audio.pause();return;}
    try{await ensureGraph();if(disposed||intent!==playIntent)return;await context!.resume();if(disposed||intent!==playIntent)return;await audio.play();}catch(error){notice(String(error));}
  }
  // ---- music queue (src/music-browser.ts): the mp3 folder beside the Player, browsed like the Preset Manager; one track at a time
  let musicQueue:readonly MusicTrack[]=[], musicIndex=-1, musicOrder:readonly MusicTrack[]=[];
  const SHUFFLE_KEY='aaavs.music.shuffle';
  let musicShuffle=(()=>{try{return localStorage.getItem(SHUFFLE_KEY)==='1';}catch{return false;}})();
  const shuffleButton=optional<HTMLButtonElement>('player-track-shuffle');
  shuffleButton?.setAttribute('aria-pressed',String(musicShuffle));
  const musicLabel=()=>musicIndex>=0&&musicQueue[musicIndex]?`${musicIndex+1}/${musicQueue.length} · ${musicQueue[musicIndex]!.name}`:'';
  /** Load one source into the audio element; `start` tries to play at once (autoplay may need a first click). */
  /** `fileName` names the track for its tags and sidecar lyrics; `file`/`lrc` are a file opened from disk and its picked .lrc. */
  function loadSource(src:{url:string;label:string;read:()=>Promise<ArrayBuffer>;fileName:string;file?:File;lrc?:File|null},start:boolean):void {
    stopLive();playIntent++;
    audio.pause();reset(false);
    if(objectUrl&&objectUrl!==src.url)URL.revokeObjectURL(objectUrl);
    objectUrl=src.url.startsWith('blob:')?src.url:null;
    audio.src=src.url;audio.playbackRate=1;audio.load();
    name.textContent=src.label;
    // one read serves the song map and the tag reader
    let bytes:Promise<ArrayBuffer>|null=null;
    const read=()=>bytes??=src.read();
    void startSongMap(read,++fileToken);
    lyricAbort?.abort();lyricReady=0;
    const trackToken=currentTrackToken=tracks.open(src.fileName);
    void (src.file?Promise.resolve(src.file):read().then(b=>new File([b],src.fileName))).then(f=>readTrack(f,src.lrc??null,trackToken)).catch(()=>{});
    if(start){const intent=playIntent;void (async()=>{try{await ensureGraph();if(intent!==playIntent)return;await context!.resume();if(intent!==playIntent)return;await audio.play();}catch{if(intent===playIntent)notice('Press Play to start the music.');}})();}
    else notice('Ready. Press Play.');
    musicBrowser?.refresh();
  }
  /** Play `queueList[index]` and queue the list (in order, or shuffled after this track while track shuffle is on). */
  function playQueue(queueList:readonly MusicTrack[],index:number,start=true):void {
    if(!queueList.length)return;
    const at=Math.max(0,Math.min(queueList.length-1,index)), first=queueList[at]!;
    musicOrder=queueList;
    if(musicShuffle){musicQueue=[first,...shuffled(queueList.filter(t=>t!==first))];musicIndex=0;}
    else{musicQueue=queueList;musicIndex=at;}
    startQueued(start);
  }
  /** Track shuffle: reorders the live queue at once (the playing track keeps playing) and is remembered on this device. */
  function setMusicShuffle(on:boolean):void {
    musicShuffle=on;
    try{localStorage.setItem(SHUFFLE_KEY,on?'1':'0');}catch{/* private mode */}
    shuffleButton?.setAttribute('aria-pressed',String(on));
    const current=musicIndex>=0?musicQueue[musicIndex]:undefined;
    if(current&&musicOrder.length){
      if(on){musicQueue=[current,...shuffled(musicOrder.filter(t=>t!==current))];musicIndex=0;}
      else{musicQueue=musicOrder;musicIndex=Math.max(0,musicOrder.indexOf(current));}
      name.textContent=musicLabel();
    }
    notice(on?'Track shuffle on.':'Track shuffle off: the queue plays in folder order.');
    musicBrowser?.refresh();
  }
  function startQueued(start:boolean):void {
    const t=musicQueue[musicIndex]!;
    const fileName=decodeURIComponent(t.url.slice(t.url.lastIndexOf('/')+1));
    loadSource({url:t.url,label:musicLabel(),fileName,read:()=>fetch(t.url).then(r=>{if(!r.ok)throw Error(`Music file unavailable (${r.status})`);return r.arrayBuffer();})},start);
  }
  function stepQueue(delta:number,start=true):boolean {
    if(!musicQueue.length)return false;
    musicIndex=(musicIndex+delta+musicQueue.length)%musicQueue.length;
    startQueued(start);
    return true;
  }
  const musicSection=optional<HTMLElement>('music');
  // a music panel that cannot be built (an older page, a minimal DOM) never stops the Player
  const musicBrowser=(()=>{try{return musicSection?new MusicBrowser(musicSection,{play:(q,i)=>playQueue(q,i),current:()=>musicIndex>=0?musicQueue[musicIndex]??null:null,editFolders,shuffle:()=>musicShuffle,setShuffle:setMusicShuffle}):null;}catch(error){console.warn('[player] music browser unavailable:',error);return null;}})();
  type MusicListing={type?:string;folder?:string|null;folders?:MusicFolder[];files?:MusicTrack[]};
  function showMusic(body:MusicListing):MusicTrack[] {
    const tracks=Array.isArray(body.files)?body.files:[];
    musicBrowser?.setTracks(tracks,body.folder??null,Array.isArray(body.folders)?body.folders:[]);
    return tracks;
  }
  async function loadMusicFolder(autostart:boolean):Promise<void> {
    const intent=playIntent;
    try{
      const response=await fetch('/api/aaavs/music',{signal:AbortSignal.timeout(30000)});
      const tracks=showMusic(await response.json() as MusicListing);
      if(autostart&&intent===playIntent&&tracks.length&&!audio.src&&!live&&!liveStarting)playQueue(tracks,0,true);
    }catch{musicBrowser?.setTracks([],null);}
  }
  /** Add or remove a server music folder; the playing queue keeps its tracks (their URLs stay valid while their folder is listed). */
  async function editFolders(change:{add:string}|{remove:string}):Promise<string|null> {
    try{
      const response=await fetch('/api/aaavs/music/folders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(change),signal:AbortSignal.timeout(60000)});
      const body=await response.json() as MusicListing&{error?:string};
      if(!response.ok)return body.error??`The server refused (${response.status}).`;
      const tracks=showMusic(body);
      if(tracks.length&&!audio.src&&!live&&!liveStarting)playQueue(tracks,0,true);
      return null;
    }catch(error){return `Could not reach the server: ${String(error)}`;}
  }
  file.addEventListener('change',()=>{
    // an audio file, optionally with its .lrc lyrics (the same stem, or the only .lrc picked)
    const picked=[...(file.files??[])],isLrc=(f:File)=>/\.lrc$/i.test(f.name),selected=picked.find(f=>!isLrc(f));if(!selected)return;
    const stem=(f:File)=>f.name.replace(/\.[^.]*$/,'').toLowerCase(),lyrics=picked.filter(isLrc);
    const lrc=lyrics.find(f=>stem(f)===stem(selected))??(lyrics.length===1?lyrics[0]!:null);
    musicQueue=[];musicIndex=-1;localFile=selected;
    loadSource({url:URL.createObjectURL(selected),label:selected.name,read:()=>selected.arrayBuffer(),fileName:selected.name,file:selected,lrc},false);
    file.value='';
  });
  // the queue continues on its own; a file opened by hand stops at its end
  audio.addEventListener('ended',()=>{if(musicQueue.length)stepQueue(1);});
  optional('player-music')?.addEventListener('click',()=>{if(musicBrowser&&!musicBrowser.isOpen)bridge.postMessage('hide-panels');musicBrowser?.toggle();});
  // the Music button stays lit while its panel is open, however it closes (button, Close, Escape, another panel)
  const musicButton=optional('player-music');
  if(musicSection&&musicButton&&typeof MutationObserver==='function'){
    const lit=()=>musicButton.setAttribute('aria-pressed',String(!musicSection.hidden));
    new MutationObserver(lit).observe(musicSection,{attributes:true,attributeFilter:['hidden']});lit();
  }
  // ---- Studio handoff (src/studio-handoff.ts): the Studio link opens the Studio on the live preset, the same track and position
  let livePreset:LivePreset|null=null;
  window.addEventListener(LIVE_PRESET_EVENT,(event)=>{livePreset=(event as CustomEvent<LivePreset>).detail??null;});
  let localFile:File|null=null;
  optional<HTMLAnchorElement>('player-studio')?.addEventListener('click',(event)=>{
    event.preventDefault();
    const track=musicIndex>=0?musicQueue[musicIndex]??null:null;
    const audioSource=track?{url:track.url,name:track.name}:localFile&&audio.src?{file:localFile}:null;
    // a Studio in its own window takes over the track: pause it here so the two do not play at once
    void studioHandoffUrl(livePreset,audioSource,audio.currentTime||0,!audio.paused).then(openStudio).then((where)=>{if(where==='window'){audio.pause();notice('The Studio opened in its own window: this window has no WebGPU (start AAAVS on D3D11 to keep one window).');}});
  });
  optional('player-track-prev')?.addEventListener('click',()=>{if(!stepQueue(-1))notice('No music queue: open the Music browser.');});
  optional('player-track-next')?.addEventListener('click',()=>{if(!stepQueue(1))notice('No music queue: open the Music browser.');});
  shuffleButton?.addEventListener('click',()=>setMusicShuffle(!musicShuffle));
  audio.addEventListener('playing',()=>{if(live)return;reset(true);notice('');play.textContent='Pause';});
  for(const event of ['pause','waiting','ended','seeking','emptied'])audio.addEventListener(event,()=>{if(live)return;reset(false);play.textContent=audio.paused?'Play':'Pause';});
  audio.addEventListener('seeked',()=>{if(live)return;songMap?.seek(audio.currentTime);reset(!audio.paused&&!audio.ended&&audio.readyState>=3);});
  audio.addEventListener('ratechange',()=>{if(live)return;if(audio.playbackRate!==1){audio.playbackRate=1;notice('The shared visualizer currently uses normal playback speed.');}reset(!audio.paused&&!audio.seeking);});
  audio.addEventListener('error',()=>{if(live)return;reset(false);notice('This audio file could not be decoded by the browser. Try a supported audio format.');});
  audio.addEventListener('loadedmetadata',()=>{if(live)return;seek.disabled=!Number.isFinite(audio.duration);seek.max=Number.isFinite(audio.duration)?String(audio.duration):'0';});
  play.addEventListener('click',()=>void togglePlayback());
  element('player-open').addEventListener('click',()=>file.click());
  element('player-stop').addEventListener('click',()=>{if(live||liveStarting){stopLive();return;}playIntent++;audio.pause();if(audio.src)audio.currentTime=0;reset(false);});
  seek.addEventListener('input',()=>{if(!live&&audio.src&&Number.isFinite(audio.duration)){reset(false);audio.currentTime=Math.max(0,Math.min(audio.duration,Number(seek.value)));}});
  volume.addEventListener('input',()=>{if(gain&&!live)gain.gain.setValueAtTime(Number(volume.value),context!.currentTime);});
  element('player-previous').addEventListener('click',()=>bridge.emit({type:'previous'}));
  element('player-next').addEventListener('click',()=>bridge.emit({type:'next'}));
  // Rating takes the same path as F6/F7 and native's toolbar buttons (a 'rate' message to the shared host).
  optional('player-rate-down')?.addEventListener('click',()=>bridge.postMessage('rate-down'));
  optional('player-rate-up')?.addEventListener('click',()=>bridge.postMessage('rate-up'));
  element('player-shuffle').addEventListener('click',()=>bridge.toggle('shuffle'));
  element('player-auto').addEventListener('click',()=>bridge.toggle('enabled'));
  optional('player-play-folder')?.addEventListener('click',()=>bridge.postMessage('play-folder'));
  element('player-manager').addEventListener('click',()=>bridge.postMessage('show-manager'));
  element('player-setups').addEventListener('click',()=>bridge.postMessage('show-setups'));
  element('player-options-button').addEventListener('click',()=>bridge.postMessage('options'));
  element('player-fullscreen').addEventListener('click',()=>void fullscreen());
  element('player-options-close').addEventListener('click',()=>options.close());
  for(const [id,key] of [['player-fetch-lyrics',FETCH_LYRICS_KEY],['player-lyrics-overlay',OVERLAY_LYRICS_KEY]]){
    const input=optional<HTMLInputElement>(id!);if(!input)continue;input.checked=lyricOption(key!);input.addEventListener('change',()=>{setLyricOption(key!,input.checked);if(key===FETCH_LYRICS_KEY){lyricAbort?.abort();lyricAttempt=0;void fetchPlayingLyrics();}});
  }
  // The Lyrics transport toggle mirrors the overlay option (Options keeps the same checkbox); lit like Shuffle when on.
  const lyricsButton=optional<HTMLButtonElement>('player-lyrics');
  const syncLyricsButton=()=>{const on=lyricOption(OVERLAY_LYRICS_KEY);lyricsButton?.setAttribute('aria-pressed',String(on));const box=optional<HTMLInputElement>('player-lyrics-overlay');if(box)box.checked=on;};
  if(lyricsButton){
    syncLyricsButton();
    lyricsButton.addEventListener('click',()=>{const on=!lyricOption(OVERLAY_LYRICS_KEY);setLyricOption(OVERLAY_LYRICS_KEY,on);
      if(on&&!lyricOption(FETCH_LYRICS_KEY))notice('Lyrics on. Tracks show lyrics from their own .lrc or tags; turn on "Fetch lyrics online" in Options to look up the rest.');});
    window.addEventListener('aaavs-lyrics-options',syncLyricsButton);
  }
  audio.addEventListener('play',()=>void fetchPlayingLyrics());
  const titleStyle=optional<HTMLSelectElement>('setting-title-card-style');
  if(titleStyle){for(const [value,label] of [['auto','Auto'],['random','Random'],...TITLE_STYLES.map(s=>[s.id,s.name])]){const o=document.createElement('option');o.value=value!;o.textContent=label!;titleStyle.append(o);}titleStyle.value=titleStyleSetting();titleStyle.addEventListener('change',()=>{setTitleStyle(titleStyle.value);});}
  const transition=element<HTMLSelectElement>('setting-transition');
  TRANSITIONS.forEach((label,index)=>{const item=document.createElement('option');item.value=String(index);item.textContent=label;transition.append(item);});
  for(const key of settingsFields)optional<HTMLInputElement|HTMLSelectElement>(`setting-${key}`)?.addEventListener('change',()=>{
    const input=optional<HTMLInputElement|HTMLSelectElement>(`setting-${key}`)!;
    const value=input instanceof HTMLInputElement&&input.type==='checkbox'?input.checked:Number(input.value);
    bridge.configure({[key]:value});
  });
  // The Random mask has dedicated binding: bit i is `setting-fadeSet<i>`, and the last set bit can never be cleared.
  for(let bit=0;bit<5;bit++)optional<HTMLInputElement>(`setting-fadeSet${bit}`)?.addEventListener('change',()=>{
    let mask=0;const known=bridge.settings.fadeRandomSet??31;
    for(let i=0;i<5;i++){const box=optional<HTMLInputElement>(`setting-fadeSet${i}`);if(box?box.checked:(known>>i)&1)mask|=1<<i;}
    if(!mask){mask=1<<bit;optional<HTMLInputElement>(`setting-fadeSet${bit}`)!.checked=true;}
    bridge.configure({fadeRandomSet:mask});
  });
  // Display preferences take the same path as native: a `display:` string that the bridge persists and echoes.
  for(const key of displayFields)optional<HTMLSelectElement>(`setting-${key}`)?.addEventListener('change',()=>{
    const value=Number(optional<HTMLSelectElement>(`setting-${key}`)!.value);
    if(Number.isInteger(value))bridge.postMessage(`display:${JSON.stringify({[key]:value})}`);
  });
  // Keep typing/space in forms local; the shared host owns the documented F keys.
  document.addEventListener('keydown',event=>{const target=event.target as HTMLElement|null;
    if((options.open||target?.matches('input,select,textarea,button'))&&event.code==='Space')event.stopImmediatePropagation();},true);
  document.addEventListener('dblclick',event=>{if(!(event.target as HTMLElement|null)?.closest('#stage'))event.stopImmediatePropagation();},true);
  function time(value:number):string {const seconds=Math.max(0,Math.floor(Number.isFinite(value)?value:0));return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;}
  function tick():void {
    if(disposed)return;
    const position=live?capturePosition():Number.isFinite(audio.currentTime)?audio.currentTime:0;
    seek.value=String(position);clock.textContent=live?`LIVE · ${time(position)}`:`${time(position)} / ${time(audio.duration)}`;
    if(bridge.ready){
      const batch=queue.take(position,live?.75:.25),duration=!live&&Number.isFinite(audio.duration)&&audio.duration>0&&audio.duration<=AUDIO_DURATION_MAX?audio.duration:null;
      bridge.emit({type:'audio',live,playing:active&&(live||!audio.paused&&!audio.seeking),visible:!document.hidden,position,epoch,...(duration===null?{}:{duration}),...batch});
    }
  }
  ticker=window.setInterval(tick,33);
  document.addEventListener('visibilitychange',()=>{reset(!document.hidden&&(live||!audio.paused&&!audio.seeking));tick();});
  window.addEventListener('pagehide',()=>{
    lyricAbort?.abort();disposed=true;spotifyGeneration++;window.clearTimeout(spotifyTimer);capture.stop();playIntent++;fileToken++;songMap?.close();tagReader.close();tracks.clear();window.clearInterval(ticker);audio.pause();reset(false);node?.disconnect();gain?.disconnect();
    if(context)void context.close();if(objectUrl)URL.revokeObjectURL(objectUrl);audio.removeAttribute('src');audio.load();
  },{once:true});
  bridge.emit({type:'settings',...freshSettings,...prefsToWire(bridge.prefs)});
  // the music folder: listed in the Music browser and, when it holds tracks, queued and started at once
  void loadMusicFolder(true);void pollSpotify();
  try{await import('./mpc-host.ts');}catch(error){notice(`Visualizer startup failed: ${String(error)}`);}
}

if(typeof document!=='undefined'&&document.getElementById('player-audio'))void startStandalonePlayer();
