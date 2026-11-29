#!/usr/bin/env bash
# Builds openEMS and CSXCAD from public source into /opt/oems, with their Python modules in
# /opt/oems/venv. About 15 minutes on a 4-core cloud container (Ubuntu 24.04).
# The reference set was produced with openEMS v0.37.0-87-gccb4472 and CSXCAD v0.7.0-11-g7a24c75.
set -ex
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q build-essential cmake git libhdf5-dev libvtk9-dev libboost-all-dev libcgal-dev \
  libtinyxml-dev qtbase5-dev libvtk9-qt-dev python3-dev cython3
cd /opt && rm -rf openEMS-Project && git clone --recursive https://github.com/thliebig/openEMS-Project.git
cd openEMS-Project
git checkout -q f1d021d   # openEMS-Project v0.37.0-29: openEMS v0.37.0-87-gccb4472, CSXCAD v0.7.0-11-g7a24c75
git submodule update --init --recursive
./update_openEMS.sh /opt/oems --python
/opt/oems/venv/bin/python -c "import openEMS, CSXCAD, numpy; print('openEMS', openEMS.__version__)"
