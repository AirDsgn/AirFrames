precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
in vec2 uv;
out vec4 frag;
uniform sampler2D src;
// xy = output-space origin, zw = reciprocal size of the full frame at
// this scale. A pixel has one coordinate, regardless of the strip size.
uniform vec4 frameMap;
vec2 globalUV(vec2 offset) {
    return (frameMap.xy+gl_FragCoord.xy+offset)*frameMap.zw;
}
const vec3 LUMA = vec3(.2126, .7152, .0722);
float yOf(vec3 c) { return dot(c,LUMA); }
float sat(float x){return clamp(x,0.,1.);}
float textureProtection(float detail){
    float remain=1.-sat(detail);
    return 1.-remain*remain*sqrt(remain);
}
float max3(vec3 c) {return max(c.r,max(c.g,c.b));}
float min3(vec3 c) {return min(c.r,min(c.g,c.b));}
vec3 fromSRGB(vec3 x) {
    return mix(pow(max((x+.055)/1.055,vec3(0.)),vec3(2.4)),x/12.92,lessThanEqual(x,vec3(.04045)));
}
vec3 toSRGB(vec3 x) {
    return mix(1.055*pow(max(x,vec3(0.)),vec3(1./2.4))-.055,x*12.92,lessThanEqual(x,vec3(.0031308)));
}
vec4 sampleAt(sampler2D tex, vec2 p) {
#ifdef MANUAL_LINEAR
    vec2 q=p*vec2(textureSize(tex,0))-.5, w=fract(q);
    ivec2 a=ivec2(floor(q)),lim=textureSize(tex,0)-1;
    return mix(mix(texelFetch(tex,clamp(a,ivec2(0),lim),0),texelFetch(tex,clamp(a+ivec2(1,0),ivec2(0),lim),0),w.x),
               mix(texelFetch(tex,clamp(a+ivec2(0,1),ivec2(0),lim),0),texelFetch(tex,clamp(a+1,ivec2(0),lim),0),w.x),w.y);
#else
    return texture(tex,p);
#endif
}
#ifdef SCREEN_SHARP
// GL presents the default framebuffer upside down relative to our sensor
// tiles. Flip the centre first to preserve the direction of every offset.
vec3 neighbor(ivec2 delta) {
    ivec2 p=ivec2(gl_FragCoord.xy),lim=textureSize(src,0)-1;
    p.y=lim.y-p.y;
    vec3 pixel=texelFetch(src,clamp(p+delta,ivec2(0),lim),0).rgb;
#ifdef MONO_INPUT
    return pixel.rrr;
#else
    return pixel;
#endif
}
vec3 current(){return neighbor(ivec2(0));}
#else
vec3 current(){return texelFetch(src,ivec2(gl_FragCoord.xy),0).rgb;}
vec3 neighbor(ivec2 delta) {
    return texelFetch(src,clamp(ivec2(gl_FragCoord.xy)+delta,ivec2(0),textureSize(src,0)-1),0).rgb;
}
#endif
vec3 neighborAt(vec2 delta) {
    ivec2 d=ivec2(floor(delta));
    vec2 f=fract(delta);
    vec3 a=neighbor(d);
    if(f.x!=0.)a=mix(a,neighbor(d+ivec2(1,0)),f.x);
    if(f.y==0.)return a;
    vec3 b=neighbor(d+ivec2(0,1));
    if(f.x!=0.)b=mix(b,neighbor(d+1),f.x);
    return mix(a,b,f.y);
}
vec3 ycc(vec3 c) {
    float y=yOf(c);
    return vec3(y,(c.b-y)*.538909,(c.r-y)*.635001);
}
vec3 rgbFromYcc(vec3 c) {
    return c.xxx + vec3(1.5748*c.z,-.187324*c.y-.468124*c.z,1.8556*c.y);
}
