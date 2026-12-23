#!/bin/bash
set -e

DRY_RUN=""
PUBLISH_FLAGS="--access public --no-git-checks"

for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN="1"
      PUBLISH_FLAGS="$PUBLISH_FLAGS --dry-run"
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--dry-run]" >&2
      exit 1
      ;;
  esac
done

echo "🔨 Building publishable packages..."
pnpm --filter @ignitionai/core \
  --filter @ignitionai/jepa \
  --filter @ignitionai/storage \
  --filter @ignitionai/environments \
  --filter @ignitionai/backend-tfjs \
  --filter @ignitionai/backend-onnx \
  --filter ignitionai \
  run build

if [ -z "$DRY_RUN" ]; then
  echo ""
  echo "🧪 Running tests..."
  pnpm --filter @ignitionai/core \
    --filter @ignitionai/jepa \
    --filter @ignitionai/storage \
    --filter @ignitionai/environments \
    --filter @ignitionai/backend-tfjs \
    --filter @ignitionai/backend-onnx \
    --filter ignitionai \
    run test
fi

echo ""
if [ -n "$DRY_RUN" ]; then
  echo "📦 Dry-run publishing packages in topological dependency order..."
else
  echo "📦 Publishing packages in topological dependency order..."
fi
echo ""

# Order matters: core first (no deps), then jepa (depends on core), then backends/storage/envs, then umbrella
pnpm --filter @ignitionai/core publish $PUBLISH_FLAGS
echo "  ✅ @ignitionai/core"

pnpm --filter @ignitionai/jepa publish $PUBLISH_FLAGS
echo "  ✅ @ignitionai/jepa"

pnpm --filter @ignitionai/storage publish $PUBLISH_FLAGS
echo "  ✅ @ignitionai/storage"

pnpm --filter @ignitionai/environments publish $PUBLISH_FLAGS
echo "  ✅ @ignitionai/environments"

pnpm --filter @ignitionai/backend-tfjs publish $PUBLISH_FLAGS
echo "  ✅ @ignitionai/backend-tfjs"

pnpm --filter @ignitionai/backend-onnx publish $PUBLISH_FLAGS
echo "  ✅ @ignitionai/backend-onnx"

# Umbrella — depends on all of the above
pnpm --filter ignitionai publish $PUBLISH_FLAGS
echo "  ✅ ignitionai"

echo ""
if [ -n "$DRY_RUN" ]; then
  echo "🎉 Dry-run complete! No packages were published."
else
  echo "🎉 All packages published!"
  echo ""
  echo "Users can now run:"
  echo "  npm install ignitionai"
fi
