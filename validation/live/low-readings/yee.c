// Yee FDTD on a graded grid with CPML on all sides, for independent_fdtd.py. Written for this check: shares no code with NobuRF.
#include <math.h>
#include <stdlib.h>
#include <omp.h>
typedef float F;
#define I(i,j,k) (((size_t)(i)*Ny+(j))*Nz+(k))
int run(int nx,int ny,int nz,const F*idx,const F*idy,const F*idz,const F*idxh,const F*idyh,const F*idzh, // cells, 1/primary, 1/dual (per node)
  const unsigned char*mx,const unsigned char*my,const unsigned char*mz,const F*ca,const F*cb,double dt,int steps,int npml,
  const F*be,const F*ce,const F*bh,const F*ch, // cpml b,c per axis: arrays [3][maxn] flattened by offsets
  int maxn,int np,const int*pi,const int*pj,const int*pk,const F*pca,const F*pcb,const F*pcs,const double*vs,const F*pdz,double*vout,int check,double stopdb,int threads){
  int Nx=nx+1,Ny=ny+1,Nz=nz+1; size_t N=(size_t)Nx*Ny*Nz; omp_set_num_threads(threads);
  F*Ex=calloc(N,4),*Ey=calloc(N,4),*Ez=calloc(N,4),*Hx=calloc(N,4),*Hy=calloc(N,4),*Hz=calloc(N,4);
  F*P[12]; for(int q=0;q<12;q++)P[q]=calloc(N,4);
  const F*bex=be,*bey=be+maxn,*bez=be+2*maxn,*cex=ce,*cey=ce+maxn,*cez=ce+2*maxn,*bhx=bh,*bhy=bh+maxn,*bhz=bh+2*maxn,*chx=ch,*chy=ch+maxn,*chz=ch+2*maxn;
  const F dm=dt/(4e-7*M_PI); double peak=0,recent=0; int n;
  #define INX(i) ((i)<npml||(i)>=nx-npml)
  #define INXE(i) ((i)<=npml||(i)>=nx-npml)
  for(n=0;n<steps;n++){
    #pragma omp parallel for schedule(static)
    for(int i=0;i<Nx;i++)for(int j=0;j<Ny;j++){ size_t c=I(i,j,0); int px=INX(i),py=j<npml||j>=ny-npml;
      F*hx=Hx+c,*hy=Hy+c,*hz=Hz+c;const F*ex=Ex+c,*ey=Ey+c,*ez=Ez+c;
      if(j<ny){const F*ezj=ez+Nz; F a=idy[j]*dm;
        #pragma omp simd
        for(int k=0;k<nz;k++)hx[k]-=(ezj[k]-ez[k])*a-(ey[k+1]-ey[k])*idz[k]*dm;
        if(py)for(int k=0;k<nz;k++){F*p=P[0]+c+k;*p=bhy[j]*(*p)+chy[j]*(ezj[k]-ez[k])*idy[j];hx[k]-=dm*(*p);}
        for(int s=0;s<2;s++)for(int k=s?nz-npml:0;k<(s?nz:npml);k++){F*p=P[1]+c+k;*p=bhz[k]*(*p)+chz[k]*(ey[k+1]-ey[k])*idz[k];hx[k]+=dm*(*p);} }
      if(i<nx){const F*ezi=ez+(size_t)Ny*Nz; F a=idx[i]*dm;
        #pragma omp simd
        for(int k=0;k<nz;k++)hy[k]-=(ex[k+1]-ex[k])*idz[k]*dm-(ezi[k]-ez[k])*a;
        if(px)for(int k=0;k<nz;k++){F*p=P[2]+c+k;*p=bhx[i]*(*p)+chx[i]*(ezi[k]-ez[k])*idx[i];hy[k]+=dm*(*p);}
        for(int s=0;s<2;s++)for(int k=s?nz-npml:0;k<(s?nz:npml);k++){F*p=P[3]+c+k;*p=bhz[k]*(*p)+chz[k]*(ex[k+1]-ex[k])*idz[k];hy[k]-=dm*(*p);} }
      if(i<nx&&j<ny){const F*eyi=ey+(size_t)Ny*Nz,*exj=ex+Nz; F a=idx[i]*dm,b=idy[j]*dm;
        #pragma omp simd
        for(int k=0;k<Nz;k++)hz[k]-=(eyi[k]-ey[k])*a-(exj[k]-ex[k])*b;
        if(px)for(int k=0;k<Nz;k++){F*p=P[4]+c+k;*p=bhx[i]*(*p)+chx[i]*(eyi[k]-ey[k])*idx[i];hz[k]-=dm*(*p);}
        if(py)for(int k=0;k<Nz;k++){F*p=P[5]+c+k;*p=bhy[j]*(*p)+chy[j]*(exj[k]-ex[k])*idy[j];hz[k]+=dm*(*p);} }
    }
    double ez0[64]; for(int q=0;q<np;q++)ez0[q]=Ez[I(pi[q],pj[q],pk[q])];
    #pragma omp parallel for schedule(static)
    for(int i=0;i<Nx;i++)for(int j=0;j<Ny;j++){ size_t c=I(i,j,0); int px=INXE(i),py=j<=npml||j>=ny-npml;
      const F*hx=Hx+c,*hy=Hy+c,*hz=Hz+c; F*ex=Ex+c,*ey=Ey+c,*ez=Ez+c; int in_i=i>0&&i<nx,in_j=j>0&&j<ny;
      if(i<nx&&in_j){const F*hzj=hz-Nz;const unsigned char*m=mx+c;F a=idyh[j];
        #pragma omp simd
        for(int k=1;k<nz;k++)ex[k]=ca[m[k]]*ex[k]+cb[m[k]]*((hz[k]-hzj[k])*a-(hy[k]-hy[k-1])*idzh[k]);
        if(py)for(int k=1;k<nz;k++){F*p=P[6]+c+k;*p=bey[j]*(*p)+cey[j]*(hz[k]-hzj[k])*a;ex[k]+=cb[m[k]]*(*p);}
        for(int s=0;s<2;s++)for(int k=s?nz-npml:1;k<(s?nz:npml+1);k++){F*p=P[7]+c+k;*p=bez[k]*(*p)+cez[k]*(hy[k]-hy[k-1])*idzh[k];ex[k]-=cb[m[k]]*(*p);} }
      if(j<ny&&in_i){const F*hzi=hz-(size_t)Ny*Nz;const unsigned char*m=my+c;F a=idxh[i];
        #pragma omp simd
        for(int k=1;k<nz;k++)ey[k]=ca[m[k]]*ey[k]+cb[m[k]]*((hx[k]-hx[k-1])*idzh[k]-(hz[k]-hzi[k])*a);
        if(px)for(int k=1;k<nz;k++){F*p=P[8]+c+k;*p=bex[i]*(*p)+cex[i]*(hz[k]-hzi[k])*a;ey[k]-=cb[m[k]]*(*p);}
        for(int s=0;s<2;s++)for(int k=s?nz-npml:1;k<(s?nz:npml+1);k++){F*p=P[9]+c+k;*p=bez[k]*(*p)+cez[k]*(hx[k]-hx[k-1])*idzh[k];ey[k]+=cb[m[k]]*(*p);} }
      if(in_i&&in_j){const F*hyi=hy-(size_t)Ny*Nz,*hxj=hx-Nz;const unsigned char*m=mz+c;F a=idxh[i],b=idyh[j];
        #pragma omp simd
        for(int k=0;k<nz;k++)ez[k]=ca[m[k]]*ez[k]+cb[m[k]]*((hy[k]-hyi[k])*a-(hx[k]-hxj[k])*b);
        if(px)for(int k=0;k<nz;k++){F*p=P[10]+c+k;*p=bex[i]*(*p)+cex[i]*(hy[k]-hyi[k])*a;ez[k]+=cb[m[k]]*(*p);}
        if(py)for(int k=0;k<nz;k++){F*p=P[11]+c+k;*p=bey[j]*(*p)+cey[j]*(hx[k]-hxj[k])*b;ez[k]-=cb[m[k]]*(*p);} }
    }
    double v=0; for(int q=0;q<np;q++){int i=pi[q],j=pj[q],k=pk[q]; size_t c=I(i,j,k);
      F curl=(Hy[c]-Hy[c-(size_t)Ny*Nz])*idxh[i]-(Hx[c]-Hx[c-Nz])*idyh[j];
      F e=pca[q]*ez0[q]+pcb[q]*curl+pcs[q]*(F)vs[n]; v-=0.5*(ez0[q]+e)*pdz[q]; Ez[c]=e; }
    vout[n]=v; double av=fabs(v); if(av>recent)recent=av; if(av>peak)peak=av;
    if((n+1)%check==0){ if(!(recent<1e6)){n=-2;break;} if(20*log10(recent/peak)<stopdb){n++;break;} recent=0; }
  }
  free(Ex);free(Ey);free(Ez);free(Hx);free(Hy);free(Hz);for(int q=0;q<12;q++)free(P[q]); return n;
}
