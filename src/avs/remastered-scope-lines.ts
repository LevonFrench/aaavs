/**
 * Bounded original line descriptors for the exact GPU raster.
 *
 * Additive lines are captured one by one: saturated sums commute, so captured
 * and CPU-rastered lines may mix. For the order-dependent blends a frame is
 * captured only as a whole and only while every line has the same colour:
 * then each pixel's result is the blend applied as many times as the pixel
 * was written, whatever the order, and the GPU raster only has to count.
 */
export class RemasteredScopeLines {
  private data = new Int32Array(6 * 1024);
  count = 0;
  enabled = false;
  readonly maxCommands = 128 * 1024;
  private estimatedPixels = 0;
  constructor(private width: number, private height: number) {}
  resize(width: number, height: number): void { this.width = width; this.height = height; this.begin(); }
  /** The colour every captured line of an order-dependent frame shares. */
  uniformColor = 0;
  begin(): void { this.count = 0; this.estimatedPixels = 0; }
  /** Capture a line of an order-dependent blend; false when the frame can no longer be counted. */
  captureUniform(x1: number, y1: number, x2: number, y2: number, color: number, requestedWidth: number): boolean {
    if (this.count > 0 && color !== this.uniformColor) return false;
    if (!this.store(x1, y1, x2, y2, color, requestedWidth)) return false;
    this.uniformColor = color;
    return true;
  }
  capture(x1: number, y1: number, x2: number, y2: number, color: number, requestedWidth: number, mode: number): boolean {
    return mode === 1 && this.store(x1, y1, x2, y2, color, requestedWidth);
  }
  private store(x1: number, y1: number, x2: number, y2: number, color: number, requestedWidth: number): boolean {
    if (!this.enabled || this.count >= this.maxCommands) return false;
    // CPU fallback retains exact behavior for unusual EEL coordinates or widths.
    if (![x1, y1, x2, y2, requestedWidth].every(Number.isSafeInteger) ||
      Math.max(Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2)) > 32768 ||
      Math.abs(x2 - x1) > 65536 || Math.abs(y2 - y1) > 65536 ||
      !Number.isFinite(color) || color < 0 || color > 0x00ffffff ||
      this.width <= 0 || this.height <= 0 || this.width > 32768 || this.height > 32768) return false;
    const lineWidth = Math.max(1, Math.min(255, requestedWidth));
    const estimate = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), 1) * lineWidth;
    if (estimate > 262144 || this.estimatedPixels + estimate > 4 * 1024 * 1024) return false;
    if (this.count * 6 === this.data.length) {
      const next = new Int32Array(Math.min(this.maxCommands * 6, this.data.length * 2));
      next.set(this.data); this.data = next;
    }
    const i = this.count++ * 6;
    this.data[i] = x1; this.data[i + 1] = y1; this.data[i + 2] = x2;
    this.data[i + 3] = y2; this.data[i + 4] = color; this.data[i + 5] = lineWidth;
    this.estimatedPixels += estimate;
    return true;
  }
  descriptors(): Int32Array { return this.data.subarray(0, this.count * 6); }
}

const ADD_SATURATED = `
  var previous=atomicLoad(&contributions[u32(index)]);
  loop {
    let r=min(255u,(previous&255u)+(source&255u));
    let g=min(255u,((previous>>8u)&255u)+((source>>8u)&255u));
    let b=min(255u,((previous>>16u)&255u)+((source>>16u)&255u));
    let value=r|(g<<8u)|(b<<16u);
    let result=atomicCompareExchangeWeak(&contributions[u32(index)],previous,value);
    if(result.exchanged){break;}
    previous=result.old_value;
  }`;
/**
 * Each work item rasterizes one line with the classic Bresenham and clipping
 * rules. A plotted pixel either adds the line's colour with saturation
 * (additive blend) or counts one write (order-dependent blends).
 */
export function buildRemasteredScopeLineRasterWgsl(width: number, height: number, count: boolean): string {
  return RASTER.replace('__WIDTH__', `${width}`).replace('__HEIGHT__', `${height}`)
    .replace('__ADD__', count ? 'atomicAdd(&contributions[u32(index)],1u);' : ADD_SATURATED);
}
const RASTER = `
struct Line { x1:i32, y1:i32, x2:i32, y2:i32, color:i32, requested_width:i32 }
@group(0) @binding(0) var<storage,read> lines:array<Line>;
@group(0) @binding(1) var<storage,read_write> contributions:array<atomic<u32>>;
const WIDTH:i32 = __WIDTH__;
const HEIGHT:i32 = __HEIGHT__;
fn add_pixel(index:i32, source:u32) {__ADD__
}
fn plot_run(start:i32,end:i32,step:i32,source:u32) {
  for(var index=start;index<end;index+=step){add_pixel(index,source);}
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&lines)){return;}
  let descriptor=lines[id.x];
  var x1=descriptor.x1; var y1=descriptor.y1;
  var x2=descriptor.x2; var y2=descriptor.y2;
  let source=u32(descriptor.color);
  let dx=abs(x2-x1); let dy=abs(y2-y1);
  let line_width=clamp(descriptor.requested_width,1,255);
  let half_width=line_width/2;
  if(dx==0){
    let left=max(x1-half_width,0); let right=min(x1-half_width+line_width,WIDTH);
    if(left>=right){return;}
    for(var y=max(min(y1,y2),0);y<min(max(y1,y2),HEIGHT-1);y++){
      let row=y*WIDTH;plot_run(row+left,row+right,1,source);
    }
    return;
  }
  if(y1==y2){
    let left=max(min(x1,x2),0); let right=min(max(x1,x2),WIDTH-1);
    if(left>=right){return;}
    for(var y=y1-half_width;y<y1-half_width+line_width;y++){
      if(y<0||y>=HEIGHT){continue;}
      let row=y*WIDTH;plot_run(row+left,row+right,1,source);
    }
    return;
  }
  if(dy<=dx){
    if(x2<x1){var temp=x1;x1=x2;x2=temp;temp=y1;y1=y2;y2=temp;}
    let increment=select(-1,1,y2>y1);
    var y=y1-half_width;var decision=2*dy-dx;
    let east=2*dy;let north_east=decision-dx;
    loop {
      if(x1>=x2){break;}
      if(x1>=0&&x1<WIDTH){
        let top=max(y,0);let bottom=min(y+line_width,HEIGHT);
        if(top<bottom){plot_run(x1+top*WIDTH,x1+bottom*WIDTH,WIDTH,source);}
      }
      if(decision<0){decision+=east;}else{decision+=north_east;y+=increment;}
      x1++;
    }
  }else{
    if(y2<y1){var temp=x1;x1=x2;x2=temp;temp=y1;y1=y2;y2=temp;}
    let increment=select(-1,1,x2>x1);
    var x=x1-half_width;var decision=2*dx-dy;
    let east=2*dx;let north_east=decision-dy;
    loop {
      if(y1>=y2){break;}
      if(y1>=0&&y1<HEIGHT){
        let left=max(x,0);let right=min(x+line_width,WIDTH);
        if(left<right){let row=y1*WIDTH;plot_run(row+left,row+right,1,source);}
      }
      if(decision<0){decision+=east;}else{decision+=north_east;x+=increment;}
      y1++;
    }
  }
}`;

/**
 * Apply one colour's line blend to each pixel as many times as the raster
 * counted. Every classic blend applied repeatedly with one source settles on
 * a fixed point or alternates between two values, so the loop stops there.
 */
export const REMASTERED_SCOPE_LINE_COUNT_COMPOSITE_WGSL = `
struct Params { mode: u32, amount: u32, color: u32, _p0: u32 }
@group(0) @binding(0) var<storage,read> counts:array<u32>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@group(0) @binding(2) var<uniform> p:Params;
fn avs_table(a:u32,b:u32)->u32 { var r=(a*b)/255u; let c=(a==147u&&(b==85u||b==170u))||(a==155u&&(b==51u||b==102u||b==153u||b==204u))||(a==171u&&(b==85u||b==170u))||(a==187u&&(b==75u||b==150u||b==165u))||(a==195u&&b==153u); if(c){r-=1u;} return r; }
fn channel(s:u32,d:u32)->u32 {
  switch p.mode {
    case 2u { return max(s,d); }
    case 4u { return select(0u,d-s,d>s); }
    case 5u { return select(0u,s-d,s>d); }
    case 6u { return avs_table(s,d)&255u; }
    case 7u { return (avs_table(s,p.amount)+avs_table(d,255u-p.amount))&255u; }
    case 9u { return min(s,d); }
    default { return s; }
  }
}
fn blend_line(s:u32,d:u32)->u32 {
  if(p.mode==3u){return ((s>>1u)&0x007f7f7fu)+((d>>1u)&0x007f7f7fu);}
  if(p.mode==8u){return (s^d)&0x00ffffffu;}
  return channel(s&255u,d&255u)|(channel((s>>8u)&255u,(d>>8u)&255u)<<8u)|(channel((s>>16u)&255u,(d>>16u)&255u)<<16u);
}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&counts)){return;}
  var remaining=counts[id.x];if(remaining==0u){return;}
  var d=destination_pixels[id.x];
  loop {
    if(remaining==0u){break;}
    let once=blend_line(p.color,d);
    if(once==d){break;}
    if(remaining==1u){d=once;break;}
    let twice=blend_line(p.color,once);
    if(twice==d){ if((remaining&1u)==1u){d=once;} break; }
    d=twice;remaining-=2u;
  }
  destination_pixels[id.x]=d;
}`;

/** Merge touched additive contributions after source framebuffer copy. */
export const REMASTERED_SCOPE_LINE_COMPOSITE_WGSL = `
@group(0) @binding(0) var<storage,read> contributions:array<u32>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&contributions)){return;}
  let source=contributions[id.x];if(source==0u){return;}
  let destination=destination_pixels[id.x];
  let r=min(255u,(source&255u)+(destination&255u));
  let g=min(255u,((source>>8u)&255u)+((destination>>8u)&255u));
  let b=min(255u,((source>>16u)&255u)+((destination>>16u)&255u));
  destination_pixels[id.x]=r|(g<<8u)|(b<<16u);
}`;
