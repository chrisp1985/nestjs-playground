import { Test, TestingModule } from "@nestjs/testing";
import { ScoutingReportService } from "./scouting-report.service.js";
import { ScoutingRequestMessage } from "../sqs/messages/scouting-request.message.js";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ScoutingService } from "./scouting.service.js";
import { ScoutingReport } from "./entities/scouting-report.entity.js";
import { LlmService } from "../llm/llm.service.js";
import { SeniorScoutingEvaluationService } from "./senior-scouting-evaluation.service.js";
import { ScoutingAnalysisInput } from "../llm/dto/scouting-analysis-input.dto.js";
import { PolicyContextService } from './policy-context.service.js';
import type { RetrievedDocumentChunk } from '../documents/types/retrieved-document-chunk.type.js';

describe('Scouting Report', () => {

    const analysis = {
        summary: 'Promising player',
        recommendation: 'promote' as const,
        reasons: ['High potential'],
    };

    const reports = {
        findOneBy: vi.fn(),
        save: vi.fn(),
    };

    const scouting = {
        findOne: vi.fn(),
    };

    const llm = {
        analyseScoutingReport: vi.fn(),
    };   

    const seniorScouting = { evaluate: vi.fn() };

    const policyContext = {
    retrievePromotionPolicies: vi.fn(),
    };

    const policyChunk: RetrievedDocumentChunk = {
    chunkId: 'POL-001:1.0:1:0',
    documentId: 'POL-001',
    version: '1.0',
    sourceFilename: 'promotion-policy.pdf',
    pageNumber: 1,
    chunkIndex: 0,
    text: 'Promotion requires evidence of senior match performance.',
    similarity: 0.82,
    };    

    let service: ScoutingReportService;

    beforeEach(async () => {
        vi.resetAllMocks();
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                ScoutingReportService,
            {
                provide: getRepositoryToken(ScoutingReport),
                useValue: reports,
            },
            {
                provide: ScoutingService,
                useValue: scouting,
            },
            {
                provide: LlmService,
                useValue: llm,
            },
            { 
                provide: SeniorScoutingEvaluationService, 
                useValue: seniorScouting 
            },
            {
                provide: PolicyContextService,
                useValue: policyContext,
            },            
        ],
    }).compile();
    policyContext.retrievePromotionPolicies.mockResolvedValue([
        policyChunk,
    ]);
        service = module.get(ScoutingReportService);
    });

    it('does not complete the report when LLM analysis fails', async () => {
        const error = new Error('LLM provider unavailable');

        const message: ScoutingRequestMessage = {
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
            requestedAt: "2026-11-12T21:35:49.248Z",
        };

        reports.findOneBy.mockResolvedValue({
            status: 'queued',
        });

        scouting.findOne.mockResolvedValue({
            playerId: 123,
            potential: 85,
            report: 'Strong technical ability',
        });

        llm.analyseScoutingReport.mockRejectedValue(error);

        await expect(
            service.process(message),
        ).rejects.toThrow('LLM provider unavailable');

        expect(reports.save).not.toHaveBeenCalled();

        expect(scouting.findOne).toHaveBeenCalledWith(123);

        const expectedInput: ScoutingAnalysisInput = {
            scouting: {
                playerId: 123,
                potential: 85,
                report: 'Strong technical ability',
            },
            policies: [
            {
                id: policyChunk.chunkId,
                text: policyChunk.text,
                documentId: policyChunk.documentId,
                version: policyChunk.version,
                sourceFilename: policyChunk.sourceFilename,
                pageNumber: policyChunk.pageNumber,
                similarity: policyChunk.similarity,
            },
            ],
        };

        expect(llm.analyseScoutingReport).toHaveBeenCalledWith(expectedInput);

        expect(llm.analyseScoutingReport).toHaveBeenCalledWith(expectedInput);
    });

    it('completes the queued report when LLM analysis succeeds', async () => {
        
        const message: ScoutingRequestMessage = {
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
            requestedAt: "2026-11-12T21:35:49.248Z",
        };

        const scoutingResult = {
            playerId: 123,
            potential: 85,
            report: 'Strong technical ability'
        }

        reports.findOneBy.mockResolvedValue({
            status: 'queued',
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
        });

        scouting.findOne.mockResolvedValue(scoutingResult);
        seniorScouting.evaluate.mockResolvedValue(null);

        llm.analyseScoutingReport.mockResolvedValue(analysis);

        await service.process(message);
        expect(reports.save).toHaveBeenCalledTimes(1);
        expect(seniorScouting.evaluate).toHaveBeenCalledWith(message.playerNo)
        expect(reports.save).toHaveBeenCalledWith(
            expect.objectContaining({
                reportId: message.reportId,
                playerNo: message.playerNo,
                status: 'completed',
                completedAt: expect.any(Date),
                requestedAt: expect.any(Date),
                result: {
                    scouting: { ...scoutingResult },
                    analysis: { ...analysis },
                    seniorEvaluation: null,
                },
            }),
        );
        const expectedInput: ScoutingAnalysisInput = {
            scouting: scoutingResult,
            policies: [
            {
                id: policyChunk.chunkId,
                text: policyChunk.text,
                documentId: policyChunk.documentId,
                version: policyChunk.version,
                sourceFilename: policyChunk.sourceFilename,
                pageNumber: policyChunk.pageNumber,
                similarity: policyChunk.similarity,
            },
            ],
        };

        expect(llm.analyseScoutingReport).toHaveBeenCalledWith(expectedInput);
    });

    it('skips processing when the report is already completed', async () => {
        const message: ScoutingRequestMessage = {
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
            requestedAt: "2026-11-12T21:35:49.248Z",
        };

        reports.findOneBy.mockResolvedValue({
            status: 'completed',
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
        });

        await service.process(message);
        expect(scouting.findOne).not.toHaveBeenCalled();
        expect(llm.analyseScoutingReport).not.toHaveBeenCalled();
        expect(reports.save).not.toHaveBeenCalled();
        expect(seniorScouting.evaluate).not.toHaveBeenCalled();
        expect(policyContext.retrievePromotionPolicies).not.toHaveBeenCalled();
    });

    it('rejects an unsupported LLM recommendation without saving the report', async () => {
        
        const message: ScoutingRequestMessage = {
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
            requestedAt: "2026-11-12T21:35:49.248Z",
        };

        const scoutingResult = {
            playerId: 123,
            potential: 85,
            report: 'Strong technical ability'
        }

        reports.findOneBy.mockResolvedValue({
            status: 'queued',
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
        });

        scouting.findOne.mockResolvedValue(scoutingResult);

        llm.analyseScoutingReport.mockResolvedValue({
            "summary": "Promising player",
            "recommendation": "sign_immediately",
            "reasons": ["High potential"]
        });

        await expect(
            service.process(message),
        ).rejects.toThrow('Invalid Recommendation received.');
        expect(reports.save).not.toHaveBeenCalled();
    });   
    
    it('rejects LLM analysis with a non-string reason without saving the report', async () => {
        
        const message: ScoutingRequestMessage = {
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
            requestedAt: "2026-11-12T21:35:49.248Z",
        };

        const scoutingResult = {
            playerId: 123,
            potential: 85,
            report: 'Strong technical ability'
        }

        reports.findOneBy.mockResolvedValue({
            status: 'queued',
            reportId: "f09389ec-018c-4835-996e-406fe671b45c",
            playerNo: 123,
        });

        scouting.findOne.mockResolvedValue(scoutingResult);

        llm.analyseScoutingReport.mockResolvedValue({
            summary: 'Promising player',
            recommendation: 'promote',
            reasons: ['High potential', 85],    
        });

        await expect(
            service.process(message),
        ).rejects.toThrow('Invalid analysis reasons.');
        expect(reports.save).not.toHaveBeenCalled();
    });       
});