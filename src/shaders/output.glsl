uniform sampler2D original;
uniform float split;
uniform int warnings;
uniform bool flip, encode, oneToOne;
vec3 displaySample(sampler2D image, vec2 p) {
    if (!oneToOne) return sampleAt(image,p).rgb;
    // Interpolated UV coordinates can miss a texel centre by a fraction of
    // an ulp. At a hard edge even that fraction is measurable at 16 bits.
    ivec2 pixel=ivec2(gl_FragCoord.xy);
    if (flip) pixel.y=textureSize(image,0).y-1-pixel.y;
    return texelFetch(image,pixel,0).rgb;
}
void main() {
    vec2 p=vec2(uv.x,flip?1.-uv.y:uv.y);
    bool before=p.x<split;
    vec3 c=before?displaySample(original,p):displaySample(src,p);
    if (encode) c=toSRGB(c);
    if(!before) {
        if((warnings&1)!=0 && min3(c)<=.002) c=vec3(.08,.31,1.);
        else if((warnings&2)!=0 && max3(c)>=.998) c=vec3(1.,.14,.1);
    }
    frag=vec4(clamp(c,0.,1.),1.);
}
