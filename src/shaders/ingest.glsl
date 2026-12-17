// The integer and normalized sources are compiled into separate programs.
#ifdef LAYERS
uniform ivec2 sourceSize, layerSize;
#ifdef INTEGER_INPUT
uniform highp usampler2DArray tiles;
#else
uniform highp sampler2DArray tiles;
#endif
#elif defined(INTEGER_INPUT)
uniform usampler2D sensor;
#endif
uniform mat3 uvMap, camera;
uniform sampler2D response;
vec3 fromProfile(vec3 code){
    int last=textureSize(response,0).y*256-1;
    ivec3 k=ivec3(code*float(last)+.5);
    vec3 linear=vec3(texelFetch(response,ivec2(k.r&255,k.r>>8),0).r,
                     texelFetch(response,ivec2(k.g&255,k.g>>8),0).g,
                     texelFetch(response,ivec2(k.b&255,k.b>>8),0).b);
    return camera*linear;
}
uniform int encoding; // 0 high-depth sRGB, 1 camera, 2 linear RGB, 3 power TRC, 4 byte sRGB
#ifndef INTEGER_INPUT
uniform vec4 transfer[64];
float byteEOTF(float v) {
    int k=int(v*255.+.5);
    return transfer[k>>2][k&3];
}
#endif
uniform float gain, gammaExp;
uniform ivec2 grid;
uniform bool aligned;
vec3 readOne(ivec2 q) {
#ifdef LAYERS
    q=clamp(q,ivec2(0),sourceSize-1);
    ivec2 layer=q/layerSize;
    int index=layer.x+layer.y*((sourceSize.x+layerSize.x-1)/layerSize.x);
    vec3 c=vec3(texelFetch(tiles,ivec3(q-layer*layerSize,index),0).rgb);
#ifdef INTEGER_INPUT
    c*=1./65535.;
#endif
#elif defined(INTEGER_INPUT)
    vec3 c = vec3(texelFetch(sensor, clamp(q,ivec2(0),textureSize(sensor,0)-1),0).rgb)*(1./65535.);
#else
    vec3 c = texelFetch(src,clamp(q,ivec2(0),textureSize(src,0)-1),0).rgb;
#endif
#if defined(DIRECT_CAMERA)
    return (camera*c)*gain;
#elif defined(DIRECT_SRGB8)
    return vec3(byteEOTF(c.r),byteEOTF(c.g),byteEOTF(c.b));
#elif defined(DIRECT_LINEAR)
    return c;
#else
#ifndef INTEGER_INPUT
    if(encoding==4) return vec3(byteEOTF(c.r),byteEOTF(c.g),byteEOTF(c.b));
#endif
    if(encoding==5) return fromProfile(c);
    if(encoding==0) return fromSRGB(c);
    if(encoding==1) return (camera*c)*gain;
    if(encoding==3) return pow(c,vec3(gammaExp));
    return c;
#endif
}
#include <area>
uniform bool coverage;
vec3 get(vec2 p) {
#ifdef LAYERS
    vec2 size=vec2(sourceSize);
#elif defined(INTEGER_INPUT)
    vec2 size=vec2(textureSize(sensor,0));
#else
    vec2 size=vec2(textureSize(src,0));
#endif
    vec2 q=(uvMap*vec3(p,1.)).xy*size;
    if(aligned) return readOne(ivec2(floor(q)));
    q-=.5;
    ivec2 j=ivec2(floor(q));
    vec2 f=fract(q);
    return mix(mix(readOne(j),readOne(j+ivec2(1,0)),f.x),
               mix(readOne(j+ivec2(0,1)),readOne(j+1),f.x),f.y);
}
void main() {
    if(coverage){frag=vec4(integralRGB(),1.);return;}
    vec3 c=vec3(0.);
    for(int j=0;j<grid.y;++j) for(int i=0;i<grid.x;++i) {
        vec2 delta=(vec2(i,j)+.5)/vec2(grid)-.5;
        c+=get(globalUV(delta));
    }
    frag=vec4(c/float(grid.x*grid.y),1.);
}
