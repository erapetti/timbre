#!/bin/bash

IP=$( ip -4 -br addr show dev wlp195s0 | awk '{print $3}' | cut -d/ -f1 )

cd /home/erapetti/claude/timbre/backend && HOST=0.0.0.0 PUBLIC_URL=http://${IP}:3000 npm run dev
