import type { TimedLine } from '../track-info.ts';
import type { SongMapJSON } from '../song-map/types.ts';
/** Approximation: vowel groups, minimum one. Vocal onsets are the analyzer's mid-band proxy,
 * not isolated vocals. Only starts within 80 ms snap; explicit enhanced LRC never snaps.
 * Ends close at the following start; all words stay within the authored line. */
export function syllables(word:string):number {return Math.max(1,word.toLowerCase().match(/[aeiouy\u00e0-\u00f6\u00f8-\u00ff]+/gu)?.length??0);}
export function timeLyricWords(lines:readonly TimedLine[],map:SongMapJSON|null):readonly TimedLine[]{
  const onsets=map?.onsets.vocal??[];
  return lines.map(line=>{
    const tokens=line.words?.length?line.words.map(w=>w.w):line.text.match(/\S+/gu)??[];
    const weights=tokens.map(syllables),total=weights.reduce((a,b)=>a+b,0);const sungSpan=Math.min(line.end-line.start,Math.max(.35,total*.32));let used=0,previous=line.start;
    const starts=tokens.map((_,i)=>{
      let at=line.words?.[i]?.start??line.start+sungSpan*used/total;used+=weights[i]!;
      if(!line.words?.length){
        const estimate=at;let best=.080000001,lo=0,hi=onsets.length;
        // Song-map onsets are sorted. Visit only the 160 ms neighborhood, not the whole song per word.
        const from=Math.max(line.start,estimate-.080000001);
        while(lo<hi){const mid=(lo+hi)>>>1;if(onsets[mid]![0]<from)lo=mid+1;else hi=mid;}
        for(let j=lo;j<onsets.length;j++){const [time,strength]=onsets[j]!;if(time>estimate+.080000001||time>=line.end)break;
          const d=Math.abs(time-estimate);if(strength>0&&d<best){best=d;at=time;}}
      }
      at=Math.max(previous,Math.min(line.end,at));previous=at;return at;
    });
    return {...line,words:tokens.map((w,i)=>({w,start:starts[i]!,end:Math.max(starts[i]!,Math.min(line.end,line.words?.[i]?.end??starts[i+1]??line.end,starts[i+1]??line.end))}))};
  });
}
