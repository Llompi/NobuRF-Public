#!/usr/bin/env bash
# Fetch the third-party board files that test Live's importers but can't be committed (no clear license):
# IPC's own IPC-2581 test cases, a BeagleBone Black IPC-2581 written by Allegro, and two Mentor PADS ODB++ jobs,
# all from one pinned commit of https://github.com/nam20485/OdbDesignTestData (about 70 MB).
# Then: npm run live:board-corpus
set -euo pipefail
COMMIT=b58ab88253b979df5fbcee56f1afb64263d4cf97
DIR="${1:-.cache/live-board-corpus}"
mkdir -p "$DIR"
if [ ! -d "$DIR/OdbDesignTestData/.git" ]; then
  git init -q "$DIR/OdbDesignTestData"
  git -C "$DIR/OdbDesignTestData" remote add origin https://github.com/nam20485/OdbDesignTestData.git
fi
git -C "$DIR/OdbDesignTestData" fetch -q --depth 1 origin "$COMMIT"
git -C "$DIR/OdbDesignTestData" checkout -q FETCH_HEAD
echo "Board corpus at $DIR/OdbDesignTestData (commit $COMMIT)"
