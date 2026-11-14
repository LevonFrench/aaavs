/** Device adaptation is separate from authored decisions. Only accepted frames feed this governor. */
export class MultiViewBudget {
  private samples:number[]=[];
  private lastChange=-Infinity;
  private cap=4;
  private scale=1;
  private settle=0;
  private failed=new Map<string,{at:number;baseline:number}>();
  private attempted=new Map<string,number>();
  get tiles(){return this.cap;}
  get resolutionScale(){return this.scale;}
  reset(max:number){this.cap=Math.max(1,Math.min(16,max));this.scale=1;this.samples=[];this.lastChange=-Infinity;this.settle=0;this.failed.clear();this.attempted.clear();}
  private key(cap=this.cap,scale=this.scale){return `${cap}:${scale}`;}
  record(ms:number,now:number,max:number):boolean {
    if(!Number.isFinite(ms)||ms<=0||!Number.isFinite(now))return false;
    if(this.settle>0){this.settle--;return false;}
    this.samples.push(ms);if(this.samples.length>60)this.samples.shift();
    if(this.samples.length<30||now-this.lastChange<2000)return false;
    const sorted=[...this.samples].sort((a,b)=>a-b),p90=sorted[Math.floor(sorted.length*.9)]!,limit=1000/60*.8;
    if(p90>limit){
      this.failed.set(this.key(),{at:now,baseline:this.attempted.get(this.key())??p90});
      if(this.scale>.5)this.scale=Math.max(.5,this.scale-.25);
      else if(this.cap>1)this.cap=this.cap>9?9:this.cap>4?4:this.cap>2?2:1;
      else return false;
    } else if(p90<7&&now-this.lastChange>12000){
      // Recovery reverses the first lever first, and advances just one step.
      const scale=this.scale<1?Math.min(1,this.scale+.25):this.scale;
      const cap=scale===this.scale&&this.cap<max?Math.min(max,this.cap<2?2:this.cap<4?4:this.cap<9?9:16):this.cap;
      if(cap===this.cap&&scale===this.scale)return false;
      const predicted=p90*(scale/this.scale)**2*(cap/this.cap);
      if(predicted>limit)return false;
      const failed=this.failed.get(this.key(cap,scale));
      if(failed){
        
        // Time alone cannot restart a limit cycle: require materially better measured headroom too.
        if(now-failed.at<60000||predicted>failed.baseline*.75)return false;
      }
      this.attempted.set(this.key(cap,scale),predicted);this.cap=cap;this.scale=scale;
    } else return false;
    this.lastChange=now;this.samples=[];this.settle=12;return true;
  }
}
