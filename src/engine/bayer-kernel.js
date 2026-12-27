// SPDX-License-Identifier: CDDL-1.0
// WGSL implementation of the two-direction AHD method, following the
// arithmetic in wasm/src/dng_ahd.hpp and LibRaw 0.23. See THIRD_PARTY.md.
// One 16x16 output group. The halo is 5 raw, 3 green, 2 Lab, 1 vote.
// 14,272 bytes of workgroup storage, below the WebGPU minimum of 16 KiB.
export const bayerKernel=/* wgsl */`
struct Area {
    width: u32, height: u32, pattern: u32, left: u32,
    top: u32, cols: u32, lines: u32, pad: u32
}
@group(0) @binding(0) var<uniform> area: Area;
@group(0) @binding(1) var<storage,read> sensor: array<u32>;
@group(0) @binding(2) var<storage,read> table: array<vec4f>;
@group(0) @binding(3) var<storage,read_write> dst: array<vec2u>;

var<workgroup> samples: array<i32,676>;
var<workgroup> greens: array<vec2i,484>;
var<workgroup> labs: array<vec3u,400>;
var<workgroup> votes: array<i32,324>;

fn color(p: vec2i) -> u32 {
    return (area.pattern >> u32((p.x & 1)*2+(p.y & 1)*4)) & 3u;
}
fn site(p: vec2i) -> i32 {
    let q=clamp(p,vec2i(0),vec2i(i32(area.width)-1,i32(area.height)-1));
    let k=u32(q.y)*area.width+u32(q.x);
    return i32((sensor[k >> 1u] >> ((k & 1u)*16u)) & 65535u);
}
fn interpolateG(k: i32, d: i32) -> i32 {
    let l=samples[k-d];
    let r=samples[k+d];
    let guess=(2*(l+r+samples[k])-samples[k-2*d]-samples[k+2*d]) >> 2u;
    return clamp(guess,min(l,r),max(l,r));
}
struct Pair {r: vec2i, g: vec2i, b: vec2i}
fn candidates(local: vec2i, origin: vec2i) -> Pair {
    let k=(local.y+5)*26+local.x+5;
    let j=(local.y+3)*22+local.x+3;
    let c=color(origin+local);
    let value=vec2i(samples[k]);
    let g=greens[j];
    var red=vec2i(0);
    var blue=vec2i(0);
    if(c==1u){
        let x=g+((vec2i(samples[k-1]+samples[k+1])-greens[j-1]-greens[j+1]) >> vec2u(1));
        let y=g+((vec2i(samples[k-26]+samples[k+26])-greens[j-22]-greens[j+22]) >> vec2u(1));
        let xr=color(origin+local+vec2i(1,0))==0u;
        red=select(y,x,xr);
        blue=select(x,y,xr);
    } else {
        let corners=samples[k-27]+samples[k-25]+samples[k+25]+samples[k+27];
        let delta=vec2i(corners+1)-greens[j-23]-greens[j-21]-greens[j+21]-greens[j+23];
        let other=g+(delta >> vec2u(2));
        red=select(other,value,c==0u);
        blue=select(other,value,c==2u);
    }
    return Pair(clamp(red,vec2i(0),vec2i(65535)),g,clamp(blue,vec2i(0),vec2i(65535)));
}
fn project(rgb: vec3i) -> vec3i {
    let xyz=table[rgb.r].xyz+table[rgb.g+65536].xyz+table[rgb.b+131072].xyz;
    let code=vec3u(clamp(xyz,vec3f(0.),vec3f(65535.)));
    let xyzLab=vec3f(table[code.x].w,table[code.y].w,table[code.z].w);
    return vec3i(i32(table[65536u+code.y].w),
                 i32(32000.*(xyzLab.x-xyzLab.y)),i32(12800.*(xyzLab.y-xyzLab.z)));
}
fn storeLab(at: i32,p: Pair){
    let h=project(vec3i(p.r.x,p.g.x,p.b.x));
    let v=project(vec3i(p.r.y,p.g.y,p.b.y));
    labs[at]=(vec3u(h)&vec3u(65535))|(vec3u(v)<<vec3u(16));
}
fn horizontal(pair: vec3u) -> vec3i {return vec3i(pair<<vec3u(16))>>vec3u(16);}
fn vertical(pair: vec3u) -> vec3i {return vec3i(pair)>>vec3u(16);}
fn gap(c: vec3i,n: vec3i) -> vec2u {
    let d=c-n;
    return vec2u(u32(abs(d.x)),u32(d.y*d.y+d.z*d.z));
}
fn vote(k: i32) -> i32 {
    let h=horizontal(labs[k]);
    let v=vertical(labs[k]);
    let left=labs[k-1];
    let right=labs[k+1];
    let up=labs[k-20];
    let down=labs[k+20];
    let l=gap(h,horizontal(left));
    let r=gap(h,horizontal(right));
    let t=gap(v,vertical(up));
    let b=gap(v,vertical(down));
    let lim=min(max(l,r),max(t,b));
    return i32(all(l<=lim))+i32(all(r<=lim))+
           i32(all(gap(h,horizontal(up))<=lim))+i32(all(gap(h,horizontal(down))<=lim))-
           i32(all(t<=lim))-i32(all(b<=lim))-
           i32(all(gap(v,vertical(left))<=lim))-i32(all(gap(v,vertical(right))<=lim));
}
fn border(p: vec2i,k: i32) -> vec3i {
    var sum=vec3i(0);
    var count=vec3i(0);
    for(var y=-1;y<=1;y++){
        for(var x=-1;x<=1;x++){
            let q=p+vec2i(x,y);
            if(all(q>=vec2i(0)) && all(q<vec2i(i32(area.width),i32(area.height)))){
                let c=color(q);
                sum[c]+=samples[k+y*26+x];
                count[c]++;
            }
        }
    }
    var rgb=sum/max(count,vec3i(1));
    rgb[color(p)]=samples[k];
    return rgb;
}
@compute @workgroup_size(16,16)
fn main(@builtin(local_invocation_index) id:u32,
        @builtin(local_invocation_id) lid:vec3u,
        @builtin(workgroup_id) group:vec3u) {
    let base=group.xy*16u;
    let origin=vec2i(base+vec2u(area.left,area.top));
    let local=vec2i(lid.xy);
    let pixel=origin+local;
    let index=i32(id);
    for(var i=index;i<676;i+=256) {
        samples[i]=site(origin+vec2i(i%26-5,i/26-5));
    }
    workgroupBarrier();
    for(var i=index;i<484;i+=256) {
        let offset=vec2i(i%22-3,i/22-3);
        let k=(offset.y+5)*26+(offset.x+5);
        if(color(origin+offset)==1u){
            greens[i]=vec2i(samples[k]);
        } else {
            greens[i]=vec2i(interpolateG(k,1),interpolateG(k,26));
        }
    }
    workgroupBarrier();
    let pair=candidates(local,origin);
    storeLab((local.y+2)*20+local.x+2,pair);
    // Two padded rows at the top and bottom, then both sides.
    if(index<144){
        var x=index%20;
        var y=index/20;
        if(index>=80){
            x=(index%4)+select(0,16,index%4>=2);
            y=(index-80)/4+2;
        } else if(index>=40){ y+=16; }
        storeLab(y*20+x,candidates(vec2i(x-2,y-2),origin));
    }
    workgroupBarrier();
    for(var i=index;i<324;i+=256){
        votes[i]=vote((i/18+1)*20+i%18+1);
    }
    workgroupBarrier();
    let outPixel=base+lid.xy;
    if(any(outPixel>=vec2u(area.cols,area.lines))){return;}
    let j=local.y*18+local.x;
    let score=votes[j]+votes[j+1]+votes[j+2]+votes[j+18]+votes[j+19]+votes[j+20]+
              votes[j+36]+votes[j+37]+votes[j+38];
    let a=vec3i(pair.r.x,pair.g.x,pair.b.x);
    let b=vec3i(pair.r.y,pair.g.y,pair.b.y);
    var rgb=select(select((a+b)/2,b,score<0),a,score>0);
    if(any(pixel<vec2i(5))||any(pixel>=vec2i(i32(area.width)-5,i32(area.height)-5))) {
        rgb=border(pixel,(local.y+5)*26+local.x+5);
    }
    dst[outPixel.y*area.cols+outPixel.x]=vec2u(u32(rgb.r)|(u32(rgb.g)<<16u),u32(rgb.b));
}
`;
