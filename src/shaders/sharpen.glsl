uniform vec4 sharp;
void addMoment(inout float mean,inout float energy,vec3 c,float w) {
    float a=yOf(c);
    mean+=w*a;
    energy+=w*a*a;
}
void main(){
    vec3 c=current();
    float y=max(0.,yOf(c)),mean=0.,energy=0.;
    float r=sharp.y;
    if(r<=1.) {
        // The bilinear samples of a sub-pixel Gaussian share all nine
        // texels. Reuse them while retaining the same interpolation and
        // accumulation order as the general radius branch.
        vec3 l=neighbor(ivec2(-1,0)),ri=neighbor(ivec2(1,0));
        vec3 u=neighbor(ivec2(0,-1)),d=neighbor(ivec2(0,1));
        vec3 ul=neighbor(ivec2(-1,-1)),ur=neighbor(ivec2(1,-1));
        vec3 dl=neighbor(ivec2(-1,1)),dr=neighbor(ivec2(1,1));
        float f=1.-r;
        vec3 west=mix(l,c,f),east=mix(c,ri,r);
        addMoment(mean,energy,mix(mix(ul,u,f),west,f),.0625);
        addMoment(mean,energy,west,.125);
        addMoment(mean,energy,mix(west,mix(dl,d,f),r),.0625);
        addMoment(mean,energy,mix(u,c,f),.125);
        addMoment(mean,energy,c,.25);
        addMoment(mean,energy,mix(c,d,r),.125);
        addMoment(mean,energy,mix(mix(u,ur,r),east,f),.0625);
        addMoment(mean,energy,east,.125);
        addMoment(mean,energy,mix(east,mix(d,dr,r),r),.0625);
    } else {
        for(int i=-1;i<=1;++i) for(int j=-1;j<=1;++j){
            float w=float((2-abs(i))*(2-abs(j)))/16.;
            addMoment(mean,energy,neighborAt(vec2(i,j)*r),w);
        }
    }
    float edge=sqrt(max(energy-mean*mean,0.))/(.02+sqrt(y));
    float mask=sharp.w==0.?1.:smoothstep(.065*sharp.w,.065*sharp.w+.045,edge);
    float difference=y-mean, limit=(.028+.082*sharp.z)*(.3+sqrt(y));
    float delta=limit*tanh(difference*sharp.x*(.95+sharp.z)/limit)*mask;
    vec3 corrected=max(vec3(0.),c*(1.+delta/(y+.002)));
#ifdef SCREEN_SHARP
    frag=vec4(clamp(toSRGB(corrected),0.,1.),1.);
#else
    frag=vec4(corrected,1.);
#endif
}

