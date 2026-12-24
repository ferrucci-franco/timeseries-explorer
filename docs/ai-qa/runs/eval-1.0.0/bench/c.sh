#!/bin/bash
# usage: c.sh cmd [json]
curl -s -m 900 -X POST "http://127.0.0.1:7788/$1" -d "${2:-}"
