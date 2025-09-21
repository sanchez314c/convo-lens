# Deployment

## Distribution

MindSight is distributed as:

1. Source code via GitHub (clone and run)
2. Packaged Electron app (platform-specific)

## Release Process

1. Update version in root `package.json`
2. Update `CHANGELOG.md`
3. Build all workspaces: `npm run build`
4. Package: `npm run package`
5. Test the packaged app
6. Tag release: `git tag vX.X.X`
7. Create GitHub release with packaged artifacts

## Platform Notes

- **Linux**: Requires `kernel.unprivileged_userns_clone=1` for Electron sandbox
- **macOS**: Use `run-source-mac.sh` which handles MPS GPU detection
- **Windows**: Use `run-source-windows.bat`

## Python Backend Bundling

The Python microservice runs as a subprocess managed by `electron/services/python-manager.ts`. For distribution, the Python environment needs to be bundled or users must install Python dependencies separately.
