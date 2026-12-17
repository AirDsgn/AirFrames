// Evaluate a sliding frame rather than placing a point at the centroid
// of two unrelated peaks. Partial cell intersections matter at both edges.
uniform float span;
uniform int intervals;
void main() {
    int count=textureSize(src,0).x;
    float n=float(count);
    float position=(gl_FragCoord.x-.5)/float(intervals);
    float width=n*span;
    float left=(n-width)*position;
    float right=left+width,centre=.5*(left+right);
    float score=0.;
    for(int j=0;j<count;j++) {
        float x=float(j);
        float coverage=max(0.,min(right,x+1.)-max(left,x));
        float d=min(1.,2.*abs(x+.5-centre)/width);
        float interior=1.-.10*d*d-.045*smoothstep(.80,1.,d);
        score+=texelFetch(src,ivec2(j,0),0).r*coverage*interior;
    }
    float offset=2.*centre/n-1.;
    frag=vec4(score*(1.-.03*offset*offset),centre/n,0.,1.);
}
