void main() {
    ivec2 p=ivec2(gl_FragCoord.xy)*2;
    ivec2 edge=textureSize(src,0)-1;
    frag=(texelFetch(src,p,0)+texelFetch(src,min(edge,p+ivec2(1,0)),0)+
          texelFetch(src,min(edge,p+ivec2(0,1)),0)+texelFetch(src,min(edge,p+1),0))*.25;
}
