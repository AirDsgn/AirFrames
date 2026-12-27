// Catalog only. Input is the packed, black-subtracted, WB-scaled R16UI
// plane, never the embedded camera JPEG. A 2x2 CFA contributes exactly the
// same R, truncated mean G and B as Mosaic::bin. Mono has no CFA.
uniform usampler2D sensor;
uniform ivec2 extent,outputSize,origin,redAt;
uniform bool rawMono;

uint code(ivec2 p){return texelFetch(sensor,p,0).r;}
uvec3 binAt(ivec2 p){
    if(rawMono)return uvec3(code(p));
    ivec2 q=origin+2*p;
    uint r=code(q+redAt),b=code(q+1-redAt);
    uint a=code(q+ivec2(redAt.x,1-redAt.y));
    uint c=code(q+ivec2(1-redAt.x,redAt.y));
    return uvec3(r,(a+c)>>1u,b);
}
void main(){
    ivec2 p=ivec2(gl_FragCoord.xy);
    ivec2 lo=p*extent,hi=lo+extent;
    ivec2 a=lo/outputSize,b=(hi-1)/outputSize;
    vec3 sum=vec3(0.);
    float norm=1./(65535.*float(extent.x)*float(extent.y));
    for(int y=a.y;y<=b.y;y++){
        int dy=min(hi.y,(y+1)*outputSize.y)-max(lo.y,y*outputSize.y);
        // A weighted row fits uint32 (at most 65535 * extent.x).
        uvec3 row=uvec3(0u);
        for(int x=a.x;x<=b.x;x++){
            uint dx=uint(min(hi.x,(x+1)*outputSize.x)-max(lo.x,x*outputSize.x));
            row+=binAt(ivec2(x,y))*dx;
        }
        sum+=vec3(row)*(float(dy)*norm);
    }
    frag=vec4(sum,1.);
}
