# The tenant artifact registry (plan 126 addendum D9) — zot over R2.
# One container, no database; blobs/manifests live in the ZotArtifacts R2
# bucket provisioned by infra/alchemy.run.ts. Deploy target: Railway service
# `zot-registry`.
#
# The htpasswd credential is NOT baked into the image — mount a Railway
# volume (or secret file) at /config/htpasswd (see README.md, step 3).

FROM ghcr.io/project-zot/zot-linux-amd64:v2.1.8

COPY config.json /config/config.json

EXPOSE 5000

ENTRYPOINT ["/usr/bin/zot"]
CMD ["serve", "/config/config.json"]
