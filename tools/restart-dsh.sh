#!/usr/bin/env bash
set -e
export PATH="/home/ubuntu/.npm-global/bin:$PATH"

echo "=== 1. Stopping existing dsh web process ==="
OLD_PID=$(pgrep -f "dsh web" || true)
if [ -n "$OLD_PID" ]; then
  echo "Found old dsh web PID: $OLD_PID, terminating..."
  kill $OLD_PID || true
  for i in {1..10}; do
    if ! kill -0 $OLD_PID 2>/dev/null; then
      echo "Old process stopped."
      break
    fi
    sleep 1
  done
  if kill -0 $OLD_PID 2>/dev/null; then
    echo "Force killing old process..."
    kill -9 $OLD_PID || true
    sleep 1
  fi
else
  echo "No existing dsh web process found."
fi

echo "=== 2. Starting new dsh web in background ==="
cd /home/ubuntu
nohup /home/ubuntu/.npm-global/bin/dsh web > /home/ubuntu/dsh-web.log 2>&1 &
NEW_PID=$!
echo "Started dsh web with PID: $NEW_PID"

echo "=== 3. Waiting for dsh web to initialize ==="
for i in {1..15}; do
  if ss -lnt | grep -q ":3080 "; then
    echo "Port 3080 is listening!"
    break
  fi
  sleep 1
done

echo "=== 4. Checking recent log output ==="
sleep 2
cat /home/ubuntu/dsh-web.log

echo "=== 5. Checking listening ports ==="
ss -tulpn | grep -E ':3080|:3780|:3781|:8443'
