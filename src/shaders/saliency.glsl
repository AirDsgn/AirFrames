// One output fragment projects one row or column of an already oriented
// preview. Only one dimension can change in a fixed-aspect crop.
uniform bool across;
vec3 pixelAt(ivec2 p,ivec2 last) {
    return texelFetch(src,clamp(p,ivec2(0),last),0).rgb;
}
void main() {
    ivec2 sz=textureSize(src,0),last=sz-1;
    int lengthAcross=across?sz.y:sz.x;
    int k=int(gl_FragCoord.x);
    float mass=0.;
    for(int j=0;j<lengthAcross;j++) {
        ivec2 p=across?ivec2(k,j):ivec2(j,k);
        vec3 c=texelFetch(src,p,0).rgb;
        float dx=yOf(pixelAt(p+ivec2(1,0),last)-pixelAt(p-ivec2(1,0),last));
        float dy=yOf(pixelAt(p+ivec2(0,1),last)-pixelAt(p-ivec2(0,1),last));
        float signal=length(vec2(dx,dy))+.085*(max3(c)-min3(c));
        vec2 pos=(vec2(p)+.5)/vec2(sz);
        mass+=max(0.,signal-1.e-5)*(1.-.62*length(pos-.5));
    }
    frag=vec4(mass,0.,0.,1.);
}
