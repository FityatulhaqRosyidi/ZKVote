import { createHash, createHmac } from 'node:crypto';
import {
  IncomingMessage,
  Server,
  ServerResponse,
  createServer,
} from 'node:http';

export interface ExternalDptVoterRecord {
  externalId: string;
  fullName: string;
  department: string;
  academicStatus: 'ACTIVE' | 'LEAVE' | 'GRADUATED' | 'SUSPENDED';
  isEligible: boolean;
  eligibleElectionIds: number[];
}

export const DEFAULT_EXTERNAL_DPT_VOTERS: ExternalDptVoterRecord[] = [
  {
    externalId: '13521001',
    fullName: 'Ahmad Fauzan Pratama',
    department: 'Teknik Informatika',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521002',
    fullName: 'Siti Aisyah Putri',
    department: 'Teknik Informatika',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521003',
    fullName: 'Budi Santoso Wijaya',
    department: 'Sistem dan Teknologi Informasi',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521004',
    fullName: 'Dewi Lestari Ningrum',
    department: 'Sistem dan Teknologi Informasi',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521005',
    fullName: 'Rizky Ramadhan',
    department: 'Teknik Elektro',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521006',
    fullName: 'Nadia Maharani',
    department: 'Teknik Informatika',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521007',
    fullName: 'Dimas Arya Saputra',
    department: 'Teknik Telekomunikasi',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521008',
    fullName: 'Putri Wulandari',
    department: 'Sistem dan Teknologi Informasi',
    academicStatus: 'ACTIVE',
    isEligible: true,
    eligibleElectionIds: [1],
  },
  {
    externalId: '13521099',
    fullName: 'Hendra Kusuma (Cuti Akademik)',
    department: 'Teknik Informatika',
    academicStatus: 'LEAVE',
    isEligible: false,
    eligibleElectionIds: [],
  },
];

const DEFAULT_MOCK_SECRET =
  process.env.EXTERNAL_DPT_SECRET ?? 'zkvote-external-dpt-mock-secret';

export function computeExternalEligibilityProof(params: {
  externalId: string;
  electionId: number;
  identityCommitment?: string;
  secret?: string;
}): string {
  const hmac = createHmac('sha256', params.secret ?? DEFAULT_MOCK_SECRET);
  hmac.update(
    `ZKVOTE_DPT_PROOF:${params.electionId}:${params.externalId}:${params.identityCommitment ?? ''}`,
  );
  return `0x${hmac.digest('hex')}`;
}

export function computeDptMerkleDigest(
  voters: ExternalDptVoterRecord[],
): string {
  const canonical = voters
    .filter((v) => v.isEligible)
    .map((v) => `${v.externalId}:${v.department}:${v.academicStatus}`)
    .sort()
    .join('|');
  return `0x${createHash('sha256').update(canonical).digest('hex')}`;
}

export interface RegistryMockServerOptions {
  voters?: ExternalDptVoterRecord[];
  secret?: string;
  apiKey?: string;
}

export interface RegistryMockResponse {
  statusCode: number;
  body: unknown;
}

/**
 * Handler utama logika REST API DPT eksternal (`registry-mock`).
 */
export function handleRegistryMockRequest(
  req: {
    method: string;
    url: string;
    headers?: Record<string, string | string[] | undefined>;
    body?: Record<string, unknown>;
  },
  options: RegistryMockServerOptions = {},
): RegistryMockResponse {
  const voters = options.voters ?? DEFAULT_EXTERNAL_DPT_VOTERS;
  const voterMap = new Map<string, ExternalDptVoterRecord>(
    voters.map((v) => [v.externalId, v]),
  );
  const secret = options.secret ?? DEFAULT_MOCK_SECRET;
  const requiredApiKey =
    options.apiKey ?? process.env.EXTERNAL_REGISTRY_API_KEY?.trim() ?? '';

  const method = req.method.toUpperCase();
  const parsedUrl = new URL(req.url, 'http://127.0.0.1');
  const pathname = parsedUrl.pathname;

  if (method === 'GET' && pathname === '/health') {
    return {
      statusCode: 200,
      body: {
        status: 'ok',
        service: 'zkvote-registry-mock',
        totalVoters: voters.length,
        eligibleVoters: voters.filter((v) => v.isEligible).length,
        dptDigest: computeDptMerkleDigest(voters),
      },
    };
  }

  // OP-01: Batasi akses endpoint /api/* menggunakan header x-api-key jika dikonfigurasi
  if (requiredApiKey && pathname.startsWith('/api/')) {
    const rawHeader =
      req.headers?.['x-api-key'] ?? req.headers?.['X-Api-Key'];
    const providedKey = Array.isArray(rawHeader)
      ? rawHeader[0]?.trim()
      : rawHeader?.trim();
    if (!providedKey || providedKey !== requiredApiKey) {
      return {
        statusCode: 401,
        body: {
          error: 'UNAUTHORIZED',
          message: 'API key DPT eksternal tidak valid atau tidak disertakan',
        },
      };
    }
  }

  if (method === 'GET' && pathname === '/api/dpt/voters') {
    const electionIdParam = parsedUrl.searchParams.get('electionId');
    const onlyEligible = parsedUrl.searchParams.get('eligible') === 'true';

    let list = [...voters];
    if (electionIdParam !== null) {
      const electionId = Number(electionIdParam);
      list = list.filter((v) => v.eligibleElectionIds.includes(electionId));
    }
    if (onlyEligible) {
      list = list.filter((v) => v.isEligible);
    }

    return {
      statusCode: 200,
      body: {
        count: list.length,
        dptDigest: computeDptMerkleDigest(voters),
        voters: list,
      },
    };
  }

  const voterMatch = pathname.match(/^\/api\/dpt\/voters\/([^/]+)$/);
  if (method === 'GET' && voterMatch) {
    const externalId = decodeURIComponent(voterMatch[1]);
    const voter = voterMap.get(externalId);

    if (!voter) {
      return {
        statusCode: 404,
        body: {
          error: 'NOT_FOUND',
          message: `Data pemilih dengan NIM/NIK ${externalId} tidak ditemukan di DPT eksternal`,
        },
      };
    }

    return {
      statusCode: 200,
      body: voter,
    };
  }

  if (method === 'POST' && pathname === '/api/dpt/verify-eligibility') {
    const body = req.body ?? {};
    const externalId = String(body.externalId ?? '').trim();
    const electionId = Number(body.electionId ?? 1);
    const identityCommitment =
      typeof body.identityCommitment === 'string'
        ? body.identityCommitment.trim()
        : undefined;

    if (!externalId || !Number.isInteger(electionId) || electionId <= 0) {
      return {
        statusCode: 400,
        body: {
          error: 'BAD_REQUEST',
          message:
            'Field externalId dan electionId (integer positif) wajib diisi',
        },
      };
    }

    const voter = voterMap.get(externalId);
    if (!voter) {
      return {
        statusCode: 404,
        body: {
          eligible: false,
          externalId,
          electionId,
          reason: 'NOT_FOUND_IN_DPT',
        },
      };
    }

    const isEligibleForElection =
      voter.isEligible &&
      voter.academicStatus === 'ACTIVE' &&
      voter.eligibleElectionIds.includes(electionId);

    if (!isEligibleForElection) {
      return {
        statusCode: 200,
        body: {
          eligible: false,
          externalId,
          electionId,
          academicStatus: voter.academicStatus,
          reason: 'VOTER_INELIGIBLE_OR_INACTIVE',
        },
      };
    }

    const externalEligibilityProof = computeExternalEligibilityProof({
      externalId,
      electionId,
      identityCommitment,
      secret,
    });

    return {
      statusCode: 200,
      body: {
        eligible: true,
        externalId,
        electionId,
        department: voter.department,
        academicStatus: voter.academicStatus,
        externalEligibilityProof,
      },
    };
  }

  return {
    statusCode: 404,
    body: {
      error: 'NOT_FOUND',
      message: `Endpoint ${method} ${pathname} tidak ditemukan`,
    },
  };
}

/**
 * Membuat fungsi fetch in-process untuk pengujian terhadap registry-mock.
 */
export function createRegistryMockFetch(
  options: RegistryMockServerOptions = {},
): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = init?.method ?? 'GET';
    let parsedBody: Record<string, unknown> | undefined;
    if (typeof init?.body === 'string' && init.body.trim().length > 0) {
      parsedBody = JSON.parse(init.body) as Record<string, unknown>;
    }

    const normalizedHeaders: Record<string, string | undefined> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((value, key) => {
          normalizedHeaders[key.toLowerCase()] = value;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [key, value] of init.headers) {
          normalizedHeaders[key.toLowerCase()] = value;
        }
      } else {
        for (const [key, value] of Object.entries(init.headers)) {
          normalizedHeaders[key.toLowerCase()] = value;
        }
      }
    }

    const response = handleRegistryMockRequest(
      {
        method,
        url: urlStr,
        headers: normalizedHeaders,
        body: parsedBody,
      },
      options,
    );

    return new Response(JSON.stringify(response.body), {
      status: response.statusCode,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
  };
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

/**
 * Membuat instance HTTP server untuk simulasi sistem akademik / DPT eksternal.
 */
export function createRegistryMockServer(
  options: RegistryMockServerOptions = {},
): Server {
  return createServer(async (req, res) => {
    try {
      const body =
        req.method === 'POST' || req.method === 'PUT'
          ? await readJsonBody(req)
          : undefined;

      const result = handleRegistryMockRequest(
        {
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          headers: req.headers,
          body,
        },
        options,
      );

      sendJson(res, result.statusCode, result.body);
    } catch (error) {
      sendJson(res, 500, {
        error: 'INTERNAL_SERVER_ERROR',
        message: (error as Error).message,
      });
    }
  });
}

if (require.main === module) {
  const isProd = (process.env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  if (isProd && process.env.ALLOW_REGISTRY_MOCK_IN_PROD !== 'true') {
    throw new Error(
      '[OP-01 Security] registry-mock dilarang dijalankan pada mode production tanpa ALLOW_REGISTRY_MOCK_IN_PROD=true',
    );
  }
  const port = Number(process.env.PORT ?? 3002);
  const server = createRegistryMockServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(
      `[registry-mock] Server DPT Eksternal berjalan di http://127.0.0.1:${port}`,
    );
  });
}
