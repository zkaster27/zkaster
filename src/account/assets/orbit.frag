precision highp float;
/** @resolution */
uniform vec2 res;
/** @time */
uniform float tm;
/** @mouse */
uniform vec2 pointer;
/** @label Drift speed
 * @default 1.0
 * @range 0, 2
 */
uniform float speed;
/** @label Pointer response
 * @default 1.0
 * @range 0, 2
 */
uniform float response;
vec3 rgb;
vec2 px,mouse,aspect;
void ball(vec2 c,float r,float depth,float phase,vec3 pigment,float softness){
 r*=.57; softness*=.56; float t=tm*speed*(.135+.006*phase)+phase;
 c+=vec2(sin(t),.85*cos(t))*(14.+depth*19.);
 vec2 delta=(mouse-c)*aspect;
 float dist=length(delta);
 float nearBall=response*(1.-smoothstep(r*.55,r+76.,dist));
 float contact=response*(1.-smoothstep(.5*r,r+5.,dist));
 vec2 localDir=delta/sqrt(dot(delta,delta)+r*r+400.);
 c-=localDir*nearBall*(11.+5.*depth);
 float bounce=contact*sin(tm*3.1+phase);
 r*=1.+contact*.105+.033*bounce;
 vec2 p=(px-c)*aspect/r*vec2(1.+.039*bounce,1.-.039*bounce);
 float l=length(p),aa=(.75+softness)/r;
 if(l>1.+2.*aa)return;
 vec3 n=vec3(p,sqrt(max(0.,1.-dot(p,p))));
 vec3 L=normalize(vec3(-.44,-.8,.51));
 float k=max(0.,dot(n,L));
 float rim=pow(1.-n.z,2.3);
 vec3 amber=vec3(1.,.45,.058);
 vec3 a=pigment*(.12+.79*pow(k,.84)+.25*max(0.,pigment.b-.2))+.027*vec3(.85,.92,1.);
 float b=dot(n,normalize(vec3(.72,.68,.05)));
 a+=amber*(.035+.14*pigment.r)*pow(max(0.,b),5.);
 a+=rim*(vec3(.16,.17,.20)+amber*.18*max(0.,p.x));
 vec2 sp=p-vec2(-.32,-.49)-.18*nearBall*localDir;
 vec2 q=vec2(.83*sp.x-.56*sp.y,.56*sp.x+.83*sp.y);
 float window=length(q*vec2(3.4,8.));
 a+=vec3(1.,.982,.95)*(.22*exp(-window*window*2.7)+.055*exp(-window*1.1));
 a+=vec3(1.,.98,.93)*.42*(1.-smoothstep(.36,.88+aa*7.,window));
 a+=vec3(.65,.72,.83)*.32*exp(-17.*abs(l-.88))*max(0.,-p.y-.2);
 a+=amber*.24*exp(-32.*abs(l-.89))*max(0.,p.x*.85+p.y*.46);
 a+=vec3(.95,.98,1.)*.4*pow(max(0.,dot(n,normalize(vec3(-.94,.16,.22)))),44.);
 if(pigment.r>.99 && pigment.b<.1){
 vec2 spot=p-vec2(-.14,-.35)-.14*nearBall*localDir;
 vec2 bounceSpot=p-vec2(.41,.03)-.08*nearBall*localDir;
 float softLight=exp(-dot(spot,spot)*13.);
 float reflection=.55*exp(-dot(spot,spot)*115.)+.21*exp(-dot(bounceSpot,bounceSpot)*40.);
 float shade=smoothstep(.01,.99,p.y*.94+.23*(1.-n.z));
 a=mix(vec3(1.,.416,.012),vec3(.49,.195,.025),shade);
 a+=vec3(.065,.105,.15)*softLight+vec3(.12,.76,.94)*reflection;
 a+=vec3(.045,.055,.055)*k-.065*rim;
 }
 rgb=mix(rgb,a,(1.-smoothstep(1.-aa,1.+aa,l))*min(1.,.49+depth*.69));
}

void main(){
 vec2 reference=vec2(1200.,860.);
 vec2 scale=reference/res;
 aspect=(res/reference);
 aspect/=mix(min(aspect.x,aspect.y),max(aspect.x,aspect.y),.22);
 px=vec2(gl_FragCoord.x,res.y-gl_FragCoord.y)*scale;
 mouse=vec2(pointer.x,res.y-pointer.y)*scale;
 if(length(pointer)<.01)mouse=vec2(-500.);
 rgb=vec3(.04706,.05490,.06275);
 vec3 onyx=vec3(.098,.109,.13),gold=vec3(1.,.47,.035),pearl=vec3(.98,.985,1.);
 // Leave space above and below the card in portrait layouts.
 float portrait=1.-smoothstep(.6,1.1,res.x/res.y);
 ball(vec2(395.,117.-44.*portrait),16.,.16,3.,pearl,2.3);
 ball(vec2(1080.,383.),24.,.25,4.,gold,2.7);
 ball(vec2(184.,559.),18.,.35,5.,pearl,1.2);
 ball(vec2(882.-103.*portrait,788.),25.,.34,2.,pearl,1.3);
 ball(vec2(284.,382.),38.,.63,1.,onyx,.2);
 ball(vec2(944.,182.-53.*portrait),46.,.72,2.7,pearl,.25);
 ball(vec2(137.,195.-80.*portrait),81.,.94,5.5,gold,.15);
 ball(vec2(1029.,593.+124.*portrait),104.,1.05,1.9,onyx,.3);
 ball(vec2(109.,810.),119.,1.25,4.6,pearl,4.2);

 gl_FragColor=vec4(rgb,1.);
}
