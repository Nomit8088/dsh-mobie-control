#!/usr/bin/env bash
set -e
cd /home/ubuntu/.dsh/profiles/web
node -e "import('@dsh-mobile/bridge').then(m => console.log('Successfully imported bridge:', Object.keys(m)))"
