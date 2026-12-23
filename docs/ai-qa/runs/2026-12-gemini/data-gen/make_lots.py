"""The lots' synthetic test files and their true values (truth.json).

    python3 make_lots.py <folder>

Seeded (7): the files come out byte for byte as the runs used them
(sha256 in data.sha256), save motor.mat, whose header holds the time it was
written. Two more files were made from these for the runs: damped.csv
(damped.parquet as CSV) and vibration_h5.nc (a copy of vibration.h5).
"""
import numpy as np, pandas as pd, scipy.io, h5py, json, os
import sys
D=sys.argv[1] if len(sys.argv)>1 else '.'; os.makedirs(D,exist_ok=True); rng=np.random.default_rng(7); truth={}
# 1 damped oscillator (parquet)
fs=200; t=np.arange(0,20,1/fs); x=np.exp(-0.3*t)*np.cos(2*np.pi*1.5*t); v=np.gradient(x,t)
pd.DataFrame({'time':t,'x_m':x,'v_mps':v}).to_parquet(f'{D}/damped.parquet',index=False)
wn=np.hypot(0.3,3*np.pi); truth['damped']=dict(fd=1.5,sigma=0.3,log_dec=0.2,zeta=0.3/wn,wn=wn,fn=wn/2/np.pi,x0=1.0)
# 2 ECG-like
fs=250; t=np.arange(0,60,1/fs); hr=1.2; ph=(t*hr)%1
ecg=1.0*np.exp(-((ph-0.3)/0.012)**2)+0.15*np.exp(-((ph-0.12)/0.03)**2)+0.3*np.exp(-((ph-0.55)/0.05)**2)
ecg+=0.4*np.sin(2*np.pi*0.3*t)+0.2*np.sin(2*np.pi*50*t)+0.02*rng.standard_normal(t.size)
pd.DataFrame({'t_s':t,'ecg_mV':ecg}).to_csv(f'{D}/ecg.csv',index=False)
truth['ecg']=dict(hr_bpm=72,beats=72,rr_s=1/1.2,wander_hz=0.3,mains_hz=50)
# 3 weather calendar, gaps + NaN
idx=pd.date_range('2025-03-01',periods=60*144,freq='10min')
h=idx.hour+idx.minute/60; day=(idx-idx[0]).days
temp=15+6*np.cos(2*np.pi*(h-14)/24)+0.1*day/6+0.3*rng.standard_normal(len(idx))
hum=70-2.5*(temp-15)+1*rng.standard_normal(len(idx))
df=pd.DataFrame({'timestamp':idx,'temp_C':temp.round(3),'humidity_pct':hum.round(2)})
nan_i=rng.choice(len(df),50,replace=False); df.loc[nan_i,'humidity_pct']=np.nan
gap=(df.timestamp>='2025-03-20 06:00')&(df.timestamp<'2025-03-20 12:00'); df=df[~gap]
df.to_csv(f'{D}/weather.csv',index=False)
truth['weather']=dict(rows=len(df),gap='2025-03-20 06:00 to 12:00 (36 rows missing)',hum_nan=50,temp_mean=float(df.temp_C.mean()),daily_peak_hour=14,temp_amp=6,trend_per_day=0.1/6,hum_slope=-2.5,corr=float(df[['temp_C','humidity_pct']].corr().iloc[0,1]))
# 4 motor .mat
fs=1000; t=np.arange(0,4,1/fs); spd=np.where(t>=1,1500*(1-np.exp(-(t-1)/0.4)),0)+2*rng.standard_normal(t.size)
cur=np.where(t>=1,2+18*np.exp(-(t-1)/0.15),0.0)+0.05*rng.standard_normal(t.size)
scipy.io.savemat(f'{D}/motor.mat',{'t':t,'speed_rpm':spd,'current_A':cur})
truth['motor']=dict(tau_speed=0.4,final_rpm=1500,step_t=1,peak_current=20,cur_tau=0.15,final_current=2)
# 5 vibration hdf5
fs=2048; t=np.arange(0,10,1/fs); a1=0.5*np.sin(2*np.pi*37*t)+0.2*np.sin(2*np.pi*120*t)+0.05*rng.standard_normal(t.size)
d=int(round(0.005*fs)); a2=np.roll(a1,d)*0.8+0.05*rng.standard_normal(t.size)
with h5py.File(f'{D}/vibration.h5','w') as f:
    g=f.create_group('run1'); g['time']=t; g['acc1']=a1; g['acc2']=a2
truth['vibration']=dict(f1=37,a1=0.5,f2=120,a2=0.2,lag_s=d/fs,gain=0.8,rms_a1=float(np.sqrt(np.mean(a1**2))))
# 6 three runs
t=np.arange(0,5,0.01)
for k,g in enumerate([1,2,3],1):
    pd.DataFrame({'t':t,'y':g*(1-np.exp(-t/0.5))+0.01*rng.standard_normal(t.size)}).to_csv(f'{D}/run{k}.csv',index=False)
truth['runs']=dict(gains=[1,2,3],tau=0.5)
# 7 lissajous
t=np.arange(0,2*np.pi*4,0.005)
pd.DataFrame({'t':t,'x':np.sin(3*t),'y':np.sin(2*t+np.pi/4)}).to_csv(f'{D}/lissajous.csv',index=False)
# 8 tank leak
t=np.arange(0,3600,5.0); lvl=120-0.02*t+0.3*rng.standard_normal(t.size)
pd.DataFrame({'time_s':t,'level_cm':lvl}).to_csv(f'{D}/tank.csv',index=False)
truth['tank']=dict(slope=-0.02,intercept=120,empty_at_s=6000)
# 9 measurement distribution
vals=rng.normal(5,2,100000); pd.DataFrame({'sample':np.arange(vals.size),'value':vals}).to_csv(f'{D}/dist.csv',index=False)
truth['dist']=dict(mean=float(vals.mean()),std=float(vals.std()),p_above_9=float((vals>9).mean()))
json.dump(truth,open(f'{D}/truth.json','w'),indent=1,default=float)
print(json.dumps(truth,indent=1,default=float))

# the two derived files
pd.read_parquet(f'{D}/damped.parquet').to_csv(f'{D}/damped.csv',index=False)
import shutil; shutil.copyfile(f'{D}/vibration.h5', f'{D}/vibration_h5.nc')
