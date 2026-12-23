from pathlib import Path
import numpy as np
import pandas as pd
p = Path("test-files/csv")
def read(pattern, **kw):
    return pd.read_csv(next(p.glob(pattern)), **kw)

v = read("13_tab*", sep="\t")
x = pd.read_excel("test-files/excel/multi-sheet.xlsx", sheet_name="Measurements")
g = read("14_pvgis*", comment="#")
w = read("06_seattle*")
s = read("state-band.csv")
e = read("12_eu*", sep=";", decimal=",")
u = read("15_unix*", skiprows=1, names=["t","T","P"])
a = read("01_airline*")
print("E03",1/v.time_s.diff().median(),(v.time_s<=.02).sum(),len(v),v.iloc[[0,-1]],v.time_s.diff().median())
print("E04",len(x),x.iloc[[0,-1]])
print("E05",g.loc[g.groupby(g.time.str[:8])["G(i)"].idxmax()],len(g),g.iloc[[0,-1]],g.loc[g["G(i)"].idxmax()])
print("E09",len(w),w.date.iloc[[0,-1]])
print("E10",s.iloc[87],s.loc[s.state.ne(s.state.shift()),["time","state"]])
q=e.Puissance_kW.iloc[:25].to_numpy()
print("E14",len(q),sum(q[:-1]+q[1:])/8)
print("E15",np.corrcoef(u["T"],u.P)[0,1]**2,np.polyfit(u["T"],u.P,1),len(u))
print("E18",w.precipitation.gt(20).sum(),w.precipitation.max(),w.precipitation[w.precipitation<=20].max())
d=np.diff(v.voltage_V)/np.diff(v.time_s)
print("E19",d[:3],d.min(),d.max())
z=a.Passengers-a.Passengers.iloc[0]
print("E20",len(z),z.iloc[-1],z.min(),z.max(),a.Month[z.idxmax()])
r=w.temp_max-w.temp_min
print("E24",r.max(),w.date[r==r.max()].tolist(),r.mean())
b=v.voltage_V*v.current_A
print("E25",b.mean(),b.max(),v.time_s[b.idxmax()])
h=read("02*hourly*")
print("E29",len(h),h.groupby(h.Date.str[:4]).Temp.agg(["size","max","min"]))
print("E33",(v.time_s<=.04).sum(),v.iloc[5],v.iloc[100:121:10])
print("E34",w[w.date.between("2012-02-01","2012-02-29")].shape)
idx=100*a.Passengers/a.Passengers.iloc[0]
print("E35",idx.iloc[0],idx.max(),idx.iloc[-1],a.iloc[[0,-1]])
c=read("correlation-large.csv",usecols=["A","A_with_gaps"])
print("E28",np.histogram(c.A.iloc[:144],bins=8),len(c),c.A.iloc[:144].mean())
print("E30",c.isna().sum(),c.count(),c.corr(),(c.A-c.A_with_gaps).abs().max())
print("E39",w.columns,len(w[w.date.str.startswith("2014")]))
print("E40",len(a),len(w),a.columns,w.columns)
