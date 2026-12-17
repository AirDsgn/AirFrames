uniform vec4 sharp;
void main(){
    vec3 c=current();
    float y=max(0.,yOf(c)),mean=0.,energy=0.;
    for(int i=-1;i<=1;++i) for(int j=-1;j<=1;++j){
        float a=yOf(neighborAt(vec2(i,j)*sharp.y));
        float w=float((2-abs(i))*(2-abs(j)))/16.;
        mean+=w*a;
        energy+=w*a*a;
    }
    float edge=sqrt(max(energy-mean*mean,0.))/(.02+sqrt(y));
    float mask=sharp.w==0.?1.:smoothstep(.065*sharp.w,.065*sharp.w+.045,edge);
    float difference=y-mean, limit=(.028+.082*sharp.z)*(.3+sqrt(y));
    float delta=limit*tanh(difference*sharp.x*(.95+sharp.z)/limit)*mask;
    frag=vec4(max(vec3(0.),c*(1.+delta/(y+.002))),1.);
}
