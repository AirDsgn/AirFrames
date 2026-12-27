// Polyphase, separable Lanczos-3 in linear RGB. Only coordinates and
// weights are shared. A neutral mono plane uses R32F until the final pass.
uniform sampler2D kernels;
uniform bool vertical;
void main(){
    ivec2 p=ivec2(gl_FragCoord.xy),limit=textureSize(src,0)-1;
    int col=vertical?p.y:p.x;
    int first=int(texelFetch(kernels,ivec2(col,0),0).x);
#ifdef MONO_INPUT
    float sum=0.;
#else
    vec3 sum=vec3(0.);
#endif
    int rows=textureSize(kernels,0).y;
    for(int i=1;i<rows;i++){
        vec4 k=texelFetch(kernels,ivec2(col,i),0);
        for(int j=0;j<4;j++){
            int q=first+4*(i-1)+j;
            ivec2 at=vertical?ivec2(p.x,q):ivec2(q,p.y);
#ifdef MONO_INPUT
            sum+=texelFetch(src,clamp(at,ivec2(0),limit),0).r*k[j];
#else
            sum+=texelFetch(src,clamp(at,ivec2(0),limit),0).rgb*k[j];
#endif
        }
    }
    frag=vec4(vec3(sum),1.);
}
