// Undecimated bilateral pyramid. The source of the first pass is linear RGB.
// Later passes work in log luminance and carry the fine base and dark channel.
uniform int level, spacing;
vec4 feature(ivec2 at) {
    vec4 q=texelFetch(src,at,0);
    if(level>0)return q;
    float l=log2(max(0.,yOf(q.rgb))+.012);
    float d=max(0.,min3(q.rgb));
    return vec4(l,l,d,d);
}
void main(){
    ivec2 p=ivec2(gl_FragCoord.xy),last=textureSize(src,0)-1;
    vec4 centre=feature(p);
    float range=3.45-.23*float(level);
    vec2 mean=vec2(0.);
    float weight=0.,dark=centre.z;
    int r=level==0?2:1;
    for(int j=-r;j<=r;++j)for(int i=-r;i<=r;++i){
        ivec2 at=clamp(p+ivec2(i,j)*spacing,ivec2(0),last);
        vec4 sampleValue=feature(at);
        float k=r==1?float((2-abs(i))*(2-abs(j))):
            (i==0?6.:abs(i)==1?4.:1.)*(j==0?6.:abs(j)==1?4.:1.);
        float d=(sampleValue.x-centre.x)*range;
        float w=k*exp2(-d*d);
        mean+=w*vec2(sampleValue.x,sampleValue.w);
        weight+=w;
        dark=min(dark,sampleValue.z);
    }
    mean/=weight;
    // A 9x9 dark minimum, refined by two wider edge-aware passes.
    frag=vec4(mean.x,level<2?mean.x:centre.y,dark,level<2?dark:mean.y);
}
