# HDF5 fixtures

`plain-h5py.h5`: a plain HDF5 file as h5py writes it, no netCDF conventions —
a group `run1` with `time` (0 to 0.995 s at 200 Hz), `acc1` (a 37 Hz sine)
and `acc2` (the same, 5 ms later, ×0.8). `scripts/e2e-hdf5-open.mjs` opens it.
