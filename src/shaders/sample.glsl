// Shared continuous sampler for the general renderer and the fused Light pass.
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
