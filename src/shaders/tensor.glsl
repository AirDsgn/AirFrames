// Luma gradient structure tensor, before either denoising path.
void main(){
    float x=.5*yOf(neighbor(ivec2(1,0))-neighbor(ivec2(-1,0)));
    float y=.5*yOf(neighbor(ivec2(0,1))-neighbor(ivec2(0,-1)));
    float d1=yOf(neighbor(ivec2(1,1))-neighbor(ivec2(-1,-1)));
    float d2=yOf(neighbor(ivec2(1,-1))-neighbor(ivec2(-1,1)));
    x=.5*x+.125*(d1+d2);
    y=.5*y+.125*(d1-d2);
    frag=vec4(x*x,y*y,x*y,1.);
}
