// A 2:1 view expands each already developed sensor-space pixel to 2 by 2.
// Fractional magnification is filtered after denoise, local contrast and film.
uniform vec4 region;
uniform bool pointSample;
void main(){
    vec2 p=region.xy+gl_FragCoord.xy*region.zw;
    ivec2 dims=textureSize(src,0);
    if(pointSample)frag=texelFetch(src,clamp(ivec2(floor(p)),ivec2(0),dims-1),0);
    else frag=sampleAt(src,p/vec2(dims));
}
