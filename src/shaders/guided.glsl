// Local linear self-guidance. Use differences from the centre to keep
// the variance stable in bright, low-contrast regions.
uniform int spacing;
uniform vec3 controls;
void main() {
    float centre=yOf(current());
    float m=0.,v=0.;
    for(int i=-1;i<=1;++i) for(int j=-1;j<=1;++j){
        float k=float((2-abs(i))*(2-abs(j)))/16.;
        float d=yOf(neighbor(ivec2(i,j)*spacing))-centre;
        m+=k*d;
        v+=k*d*d;
    }
    float mean=centre+m;
    float variance=max(0.,v-m*m);
    float sigma=(.008+.036*sqrt(max(0.,mean)+.01))*(.55+1.8*controls.x)*(1.28-.6*controls.y);
    float eps=sigma*sigma/(.85+.15*float(spacing));
    float a=variance/(variance+2.3*eps);
    frag=vec4(a,(1.-a)*mean,eps,mean);
}
