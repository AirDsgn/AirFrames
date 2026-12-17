// Fast path for unprofiled, integer-aligned JPEG and WebP. The complete
// 256-entry sRGB EOTF is calculated in double precision, then uploaded once
// per draw as a portable array of sixty-four highp vec4 uniforms.
uniform vec4 transfer[64];
float linearCode(int k) {
    return transfer[k>>2][k&3];
}
vec3 readOne(ivec2 q) {
    ivec3 k=ivec3(texelFetch(src,q,0).rgb*255.+.5);
    return vec3(linearCode(k.r),linearCode(k.g),linearCode(k.b));
}
#include <area>
void main(){frag=vec4(integralRGB(),1.);}
