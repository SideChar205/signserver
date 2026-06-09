#!/bin/bash
set -e

docker login 192.168.2.22:5000 -u dev -p 1234

docker push 192.168.2.22:5000/platform-signserver:latest
