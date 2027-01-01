# The tenant artifact registry (plan 126 addendum D9) — zot over R2.
# One container, no database; blobs/manifests live in the ZotArtifacts R2
# bucket provisioned by infra/alchemy.run.ts. Deploy target: Railway service
# `zot-registry`.

FROM ghcr.io/project-zot/zot-linux-amd64:v2.1.8

COPY config.json /config/config.json
COPY htpasswd /config/htpasswd

EXPOSE 5000

ENTRYPOINT ["/usr/bin/zot"]
CMD ["serve", "/config/config.json"]
