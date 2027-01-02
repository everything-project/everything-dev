# The tenant artifact registry (plan 126 addendum D9) — zot over R2.
# One container, no database; blobs/manifests live in the ZotArtifacts R2
# bucket provisioned by infra/alchemy.run.ts. Deploy targets: Fly (primary —
# the node plane pulls over Fly's private network) or Railway.
#
# The zot image is DISTROLESS (no shell): no RUN, no script entrypoint. The
# htpasswd file (bcrypt hash only, gitignored) is COPYed in — rotate by
# editing infra/zot/htpasswd and redeploying.

FROM ghcr.io/project-zot/zot-linux-amd64:v2.1.24

COPY config.json /etc/zot/config.json
COPY htpasswd /etc/zot/htpasswd

EXPOSE 5000

ENTRYPOINT ["/usr/local/bin/zot-linux-amd64", "serve", "/etc/zot/config.json"]
