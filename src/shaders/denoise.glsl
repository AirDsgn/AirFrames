// Undecimated transform at dilations 1, 2, 4. Reconstruct luma from
// the averaged local regressions and protect edges with a bilateral band.
uniform int spacing;
uniform vec3 controls; // amount, detail protection, chroma
uniform sampler2D regression,structure;
void main() {
    vec3 c=ycc(current());
    ivec2 pos=ivec2(gl_FragCoord.xy),last=textureSize(src,0)-1;
    vec4 model=texelFetch(regression,pos,0);
    float sigmaC=(.012+.045*sqrt(max(model.w,0.)+.02))*(.65+1.4*controls.z);
    vec3 sum=vec3(0.),weights=vec3(0.);
    vec2 fit=vec2(0.);
    float edgeRisk=0.;
    for(int i=-1;i<=1;++i) for(int j=-1;j<=1;++j){
        ivec2 at=clamp(pos+ivec2(i,j)*spacing,ivec2(0),last);
        vec3 q=ycc(texelFetch(src,at,0).rgb);
        vec3 d=q-c;
        float kernel=float((2-abs(i))*(2-abs(j)))/16.;
        vec2 pair=texelFetch(regression,at,0).xy;
        fit+=kernel*pair;
        edgeRisk=max(edgeRisk,pair.x);
        float edge=d.x*d.x/(model.z*6.+1e-8);
        float col=dot(d.yz,d.yz)/(sigmaC*sigmaC*9.+1e-8);
        vec3 weight=kernel*exp2(-vec3(edge+.14*col,edge*.6+col,edge*.6+col));
        sum+=q*weight;
        weights+=weight;
    }
    vec3 base=sum/weights;
    float guided=fit.x*c.x+fit.y;
    base.x=mix(guided,base.x,.34+.66*smoothstep(.12,.54,edgeRisk));
    float retain=smoothstep(.02,1.,model.x)*(.22+.78*controls.y);
    float protection=texelFetch(structure,pos,0).x*textureProtection(controls.y);
    retain=1.-(1.-retain)*(1.-protection);
    float atten=1./(1.+.35*float(spacing-1));
    vec2 strength=vec2(controls.x*(1.-retain)*atten,controls.z*sqrt(atten));
    frag=vec4(rgbFromYcc(mix(c,base,strength.xyy)),1.);
}
