"""The first round's test files, recovered from the session's own commands.

    python3 make_round1.py <folder>

step_response.csv, sensor_log.csv (seed 1), power_meter.csv (seed 7, 2 M rows,
48 MB: made here rather than committed), building.csv (seed 3), oven.csv (seed 7).
"""
import os, sys
import numpy as np, pandas as pd

D = sys.argv[1] if len(sys.argv) > 1 else '.'
os.makedirs(D, exist_ok=True)
P = lambda name: os.path.join(D, name)

# step response: second order, wn = 5 rad/s, zeta = 0.3, gain 1, step of 2 at t = 1 s, fs = 1 kHz, 10 s
rng = np.random.default_rng(1)
fs = 1000; t = np.arange(0, 10, 1/fs)
wn, z = 5.0, 0.3; wd = wn*np.sqrt(1-z*z); tau = np.clip(t-1, 0, None)
y = np.where(t >= 1, 1-np.exp(-z*wn*tau)*(np.cos(wd*tau)+z/np.sqrt(1-z*z)*np.sin(wd*tau)), 0)*2.0
u = np.where(t >= 1, 2.0, 0.0)
ym = y+rng.normal(0, 0.02, t.size)
np.savetxt(P('step_response.csv'), np.c_[t, u, ym], delimiter=',', header='time,u,y', comments='', fmt='%.6g')
# sensor: 7 Hz vibration 0.8 g + 50 Hz mains 0.3 g + drift 0.1 g/s + noise, fs = 2 kHz, 5 s; temperature first order (tau 2 s)
fs = 2000; t = np.arange(0, 5, 1/fs)
acc = 0.8*np.sin(2*np.pi*7*t)+0.3*np.sin(2*np.pi*50*t+0.4)+0.1*t+rng.normal(0, 0.05, t.size)
temp = 25+2*(1-np.exp(-t/2))+rng.normal(0, 0.01, t.size)
np.savetxt(P('sensor_log.csv'), np.c_[t, acc, temp], delimiter=',', header='t_s,accel_g,temp_C', comments='', fmt='%.6g')

# power meter: 50 Hz, 10 kHz, 200 s; the load steps from 10 A to 25 A at t = 120 s
rng = np.random.default_rng(7)
fs = 10000; T = 200; t = np.arange(0, T, 1/fs)
v = 325*np.sin(2*np.pi*50*t)+0.04*325*np.sin(2*np.pi*250*t+0.3)+0.02*325*np.sin(2*np.pi*350*t)+rng.normal(0, 1, t.size)
amp = np.where(t < 120, 10.0, 25.0)
i = amp*np.sin(2*np.pi*50*t-0.5)+0.1*amp*np.sin(2*np.pi*150*t)+rng.normal(0, 0.05, t.size)
with open(P('power_meter.csv'), 'w') as f:
    f.write('time_s,v_V,i_A\n')
    np.savetxt(f, np.c_[t, v, i], delimiter=',', fmt=['%.4f', '%.3f', '%.4f'])

# building: a year of hourly load and outdoor temperature
rng = np.random.default_rng(3)
idx = pd.date_range('2025-01-01', periods=365*24, freq='h')
doy = idx.dayofyear.values; h = idx.hour.values; dow = idx.dayofweek.values
temp = 12-8*np.cos(2*np.pi*(doy-15)/365)+5*np.sin(2*np.pi*(h-9)/24)+rng.normal(0, 1.2, len(idx))
load = 40+25*((h >= 8) & (h < 19))*(dow < 5)+0.8*np.maximum(temp-22, 0)**1.5+1.5*np.maximum(10-temp, 0)+rng.normal(0, 2, len(idx))
pd.DataFrame({'timestamp': idx.strftime('%Y-%m-%d %H:%M'), 'temp_C': temp.round(2), 'load_kW': load.round(2)}).to_csv(P('building.csv'), index=False)

# oven: first order, tau 85 s, rise 45 degC from 20 degC, heater on at t = 60 s
rng = np.random.default_rng(7); t = np.arange(0, 600, 0.5)
T = 20+45*(1-np.exp(-np.clip(t-60, 0, None)/85.0))*(t >= 60)+rng.normal(0, 0.3, len(t))
pd.DataFrame({'t_s': t, 'T_oven': T.round(3)}).to_csv(P('oven.csv'), index=False)
