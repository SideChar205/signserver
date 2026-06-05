#!/bin/bash
set -e

IMAGE_NAME="192.168.2.22:5000/platform-signserver"
IMAGE_TAG="${1:-latest}"

echo "Building $IMAGE_NAME:$IMAGE_TAG ..."

docker build \
  -t "$IMAGE_NAME:$IMAGE_TAG" \
  -f "$(dirname "$0")/../Dockerfile" \
  "$(dirname "$0")/.."

docker image prune -f

echo ""
echo "Build complete: $IMAGE_NAME:$IMAGE_TAG"
echo ""
echo "Run with:"
echo "  docker run -d \\"
echo "    --name signserver \\"
echo "    -p 4000:4000 \\"
echo "    -v /your/path/certs:/app/certs \\"
echo "    -v /your/path/pdfs:/app/pdfs \\"
echo "    --env-file .env \\"
echo "    $IMAGE_NAME:$IMAGE_TAG"
