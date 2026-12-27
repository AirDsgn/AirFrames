// Exactly the same scene transform as ingest + tone + the first 2×2 box.
// Apply the nonlinear response to each photosite BEFORE combining samples.
// A monochrome DNG has just 65,536 possible input codes. A float texture
// holds the result for every code without approximation or interpolation.
#ifndef LIGHT_MONO
#define COMBINE
#include <tone>
uniform float gain;
#endif
#ifdef LIGHT_TABLE
void main() {
    ivec2 p=ivec2(gl_FragCoord.xy);
    float code=float(p.y*256+p.x)*(1./65535.);
    frag=vec4(toneRGB(vec3(code)*gain),1.);
}
#else
uniform usampler2D sensor;
uniform ivec2 firstPixel,stepX,stepY,extent;
uniform bool reduce2;
#ifndef LIGHT_MONO
uniform mat3 camera;
#endif
#ifdef FRACTIONAL
uniform mat3 uvMap;
uniform bool aligned,oneChannel;
vec3 readOne(ivec2 q) {
    vec3 c=vec3(texelFetch(sensor,clamp(q,ivec2(0),textureSize(sensor,0)-1),0).rgb)*(1./65535.);
    if(oneChannel)c=c.rrr;
    return (camera*c)*gain;
}
#include <sample>
vec3 developAt(ivec2 p) {
    return toneRGB(get((vec2(p)+.5)*frameMap.zw));
}
#else
vec3 developAt(ivec2 p) {
    ivec2 q=firstPixel+p.x*stepX+p.y*stepY;
#ifdef LIGHT_MONO
    int code=int(texelFetch(sensor,q,0).r);
    return texelFetch(src,ivec2(code&255,code>>8),0).rgb;
#else
    vec3 c=vec3(texelFetch(sensor,q,0).rgb)*(1./65535.);
    return toneRGB((camera*c)*gain);
#endif
}
#endif
void main() {
    ivec2 p=ivec2(gl_FragCoord.xy);
    if(!reduce2){frag=vec4(developAt(p),1.);return;}
    p*=2;
    ivec2 e=min(p+1,extent-1);
    vec3 sum=developAt(p)+developAt(ivec2(e.x,p.y))+
             developAt(ivec2(p.x,e.y))+developAt(e);
    frag=vec4(sum*.25,1.);
}
#endif
