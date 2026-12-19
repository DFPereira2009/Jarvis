## Summary

Describe the changes made in this pull request and why they are needed.

## Type of Change

- [ ] Bug fix
- [ ] New feature
- [ ] Documentation / repository hygiene
- [ ] Desktop packaging / CI

## Verification Checklist

- [ ] `npm run lint` passes with zero errors
- [ ] `npm run build` succeeds
- [ ] `npm run test:all` passes (`core`, `memory`, `research`, `printer`, `electron`)
- [ ] Documentation updated if user-facing behavior or commands changed
- [ ] Security boundaries preserved (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, no secrets in frontend)
