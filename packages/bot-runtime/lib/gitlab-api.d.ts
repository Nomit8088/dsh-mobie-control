import { z } from "zod";
import { type BotConnectorApiRequest } from "./rest-api-common.ts";
export { BotConnectorApiError, type BotConnectorApiInput, type BotConnectorApiRequest } from "./rest-api-common.ts";
export declare const gitlabReadActionSchema: z.ZodDiscriminatedUnion<readonly [z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    action: z.ZodLiteral<"search">;
    scope: z.ZodEnum<{
        blobs: "blobs";
        issues: "issues";
        projects: "projects";
        merge_requests: "merge_requests";
        commits: "commits";
    }>;
    query: z.ZodString;
    projectId: z.ZodOptional<z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>>;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    action: z.ZodLiteral<"list_projects">;
    query: z.ZodOptional<z.ZodString>;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_project">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    path: z.ZodString;
    ref: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_file">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    path: z.ZodOptional<z.ZodString>;
    ref: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_tree">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    query: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_branches">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    branch: z.ZodString;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_branch">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    ref: z.ZodOptional<z.ZodString>;
    path: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_commits">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    ref: z.ZodString;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_commit">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    query: z.ZodOptional<z.ZodString>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
    }>>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_issues">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    query: z.ZodOptional<z.ZodString>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
        merged: "merged";
    }>>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_merge_requests">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    ref: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_pipelines">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    pipelineId: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_pipeline">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    pipelineId: z.ZodOptional<z.ZodNumber>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_jobs">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    jobId: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_job">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>], "action">;
export declare const gitlabWriteActionSchema: z.ZodDiscriminatedUnion<readonly [z.ZodObject<{
    title: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"create_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    body: z.ZodString;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"comment_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
    }>>;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"update_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    title: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    sourceBranch: z.ZodString;
    targetBranch: z.ZodString;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"create_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    body: z.ZodString;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"comment_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
    }>>;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"update_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>], "action">;
export declare const gitlabActionSchema: z.ZodDiscriminatedUnion<[z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    action: z.ZodLiteral<"search">;
    scope: z.ZodEnum<{
        blobs: "blobs";
        issues: "issues";
        projects: "projects";
        merge_requests: "merge_requests";
        commits: "commits";
    }>;
    query: z.ZodString;
    projectId: z.ZodOptional<z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>>;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    action: z.ZodLiteral<"list_projects">;
    query: z.ZodOptional<z.ZodString>;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_project">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    path: z.ZodString;
    ref: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_file">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    path: z.ZodOptional<z.ZodString>;
    ref: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_tree">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    query: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_branches">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    branch: z.ZodString;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_branch">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    ref: z.ZodOptional<z.ZodString>;
    path: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_commits">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    ref: z.ZodString;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_commit">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    query: z.ZodOptional<z.ZodString>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
    }>>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_issues">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    query: z.ZodOptional<z.ZodString>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
        merged: "merged";
    }>>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_merge_requests">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    ref: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_pipelines">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    pipelineId: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_pipeline">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    page: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    pipelineId: z.ZodOptional<z.ZodNumber>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"list_jobs">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    jobId: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"get_job">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    title: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"create_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    body: z.ZodString;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"comment_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
    }>>;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"update_issue">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    title: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    sourceBranch: z.ZodString;
    targetBranch: z.ZodString;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"create_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    body: z.ZodString;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"comment_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>, z.ZodObject<{
    labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
    state: z.ZodOptional<z.ZodEnum<{
        closed: "closed";
        opened: "opened";
    }>>;
    iid: z.ZodNumber;
    projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
    action: z.ZodLiteral<"update_merge_request">;
    instanceId: z.ZodOptional<z.ZodString>;
}, z.core.$strict>], "action">;
export type BotGitLabReadAction = z.infer<typeof gitlabReadActionSchema>;
export type BotGitLabWriteAction = z.infer<typeof gitlabWriteActionSchema>;
export type BotGitLabAction = z.infer<typeof gitlabActionSchema>;
export declare const gitlabReadToolInputSchema: z.ZodObject<{
    request: z.ZodDiscriminatedUnion<readonly [z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        action: z.ZodLiteral<"search">;
        scope: z.ZodEnum<{
            blobs: "blobs";
            issues: "issues";
            projects: "projects";
            merge_requests: "merge_requests";
            commits: "commits";
        }>;
        query: z.ZodString;
        projectId: z.ZodOptional<z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>>;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        action: z.ZodLiteral<"list_projects">;
        query: z.ZodOptional<z.ZodString>;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_project">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        path: z.ZodString;
        ref: z.ZodOptional<z.ZodString>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_file">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        path: z.ZodOptional<z.ZodString>;
        ref: z.ZodOptional<z.ZodString>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"list_tree">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        query: z.ZodOptional<z.ZodString>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"list_branches">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        branch: z.ZodString;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_branch">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        ref: z.ZodOptional<z.ZodString>;
        path: z.ZodOptional<z.ZodString>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"list_commits">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        ref: z.ZodString;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_commit">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        query: z.ZodOptional<z.ZodString>;
        state: z.ZodOptional<z.ZodEnum<{
            closed: "closed";
            opened: "opened";
        }>>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"list_issues">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        iid: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_issue">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        query: z.ZodOptional<z.ZodString>;
        state: z.ZodOptional<z.ZodEnum<{
            closed: "closed";
            opened: "opened";
            merged: "merged";
        }>>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"list_merge_requests">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        iid: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_merge_request">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        ref: z.ZodOptional<z.ZodString>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"list_pipelines">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        pipelineId: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_pipeline">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        pipelineId: z.ZodOptional<z.ZodNumber>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"list_jobs">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        jobId: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"get_job">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>], "action">;
}, z.core.$strict>;
export declare const gitlabWriteToolInputSchema: z.ZodObject<{
    request: z.ZodDiscriminatedUnion<readonly [z.ZodObject<{
        title: z.ZodString;
        description: z.ZodOptional<z.ZodString>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"create_issue">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        body: z.ZodString;
        iid: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"comment_issue">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
        state: z.ZodOptional<z.ZodEnum<{
            closed: "closed";
            opened: "opened";
        }>>;
        iid: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"update_issue">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        title: z.ZodString;
        description: z.ZodOptional<z.ZodString>;
        sourceBranch: z.ZodString;
        targetBranch: z.ZodString;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"create_merge_request">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        body: z.ZodString;
        iid: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"comment_merge_request">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>, z.ZodObject<{
        labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
        state: z.ZodOptional<z.ZodEnum<{
            closed: "closed";
            opened: "opened";
        }>>;
        iid: z.ZodNumber;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodString]>;
        action: z.ZodLiteral<"update_merge_request">;
        instanceId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>], "action">;
}, z.core.$strict>;
export declare function isGitLabWriteAction(action: BotGitLabAction): action is BotGitLabWriteAction;
export declare const GITLAB_READ_ACTION_NAMES: readonly ["list_instances", "search", "list_projects", "get_project", "get_file", "list_tree", "list_branches", "get_branch", "list_commits", "get_commit", "list_issues", "get_issue", "list_merge_requests", "get_merge_request", "list_pipelines", "get_pipeline", "list_jobs", "get_job"];
export declare const GITLAB_WRITE_ACTION_NAMES: readonly ["create_issue", "comment_issue", "update_issue", "create_merge_request", "comment_merge_request", "update_merge_request"];
/**
 * Compact model-facing flat input schema for `bot_gitlab_read`.
 * Runtime `execute` still enforces strict `gitlabReadActionSchema` + instance allowlist.
 */
export declare function createGitLabReadModelInputSchema(instanceIds: readonly [string, ...string[]]): z.ZodObject<{
    request: z.ZodObject<{
        action: z.ZodEnum<{
            search: "search";
            list_projects: "list_projects";
            get_project: "get_project";
            get_file: "get_file";
            list_tree: "list_tree";
            list_branches: "list_branches";
            get_branch: "get_branch";
            list_commits: "list_commits";
            get_commit: "get_commit";
            list_issues: "list_issues";
            get_issue: "get_issue";
            list_merge_requests: "list_merge_requests";
            get_merge_request: "get_merge_request";
            list_pipelines: "list_pipelines";
            get_pipeline: "get_pipeline";
            list_jobs: "list_jobs";
            get_job: "get_job";
            list_instances: "list_instances";
        }>;
        instanceId: z.ZodOptional<z.ZodEnum<{
            [x: string]: string;
        }>>;
        projectId: z.ZodOptional<z.ZodUnion<readonly [z.ZodNumber, z.ZodString]>>;
        scope: z.ZodOptional<z.ZodEnum<{
            blobs: "blobs";
            issues: "issues";
            projects: "projects";
            merge_requests: "merge_requests";
            commits: "commits";
        }>>;
        query: z.ZodOptional<z.ZodString>;
        path: z.ZodOptional<z.ZodString>;
        ref: z.ZodOptional<z.ZodString>;
        branch: z.ZodOptional<z.ZodString>;
        iid: z.ZodOptional<z.ZodNumber>;
        state: z.ZodOptional<z.ZodEnum<{
            closed: "closed";
            opened: "opened";
            merged: "merged";
        }>>;
        pipelineId: z.ZodOptional<z.ZodNumber>;
        jobId: z.ZodOptional<z.ZodNumber>;
        page: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>;
}, z.core.$strict>;
/**
 * Compact model-facing flat input schema for `bot_gitlab_write`.
 * Runtime `beforeApproval` and `execute` still enforce strict `gitlabWriteActionSchema` + instance allowlist.
 */
export declare function createGitLabWriteModelInputSchema(instanceIds: readonly [string, ...string[]]): z.ZodObject<{
    request: z.ZodObject<{
        action: z.ZodEnum<{
            create_issue: "create_issue";
            comment_issue: "comment_issue";
            update_issue: "update_issue";
            create_merge_request: "create_merge_request";
            comment_merge_request: "comment_merge_request";
            update_merge_request: "update_merge_request";
        }>;
        instanceId: z.ZodEnum<{
            [x: string]: string;
        }> | z.ZodOptional<z.ZodEnum<{
            [x: string]: string;
        }>>;
        projectId: z.ZodUnion<readonly [z.ZodNumber, z.ZodString]>;
        iid: z.ZodOptional<z.ZodNumber>;
        title: z.ZodOptional<z.ZodString>;
        description: z.ZodOptional<z.ZodString>;
        body: z.ZodOptional<z.ZodString>;
        labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
        state: z.ZodOptional<z.ZodEnum<{
            closed: "closed";
            opened: "opened";
        }>>;
        sourceBranch: z.ZodOptional<z.ZodString>;
        targetBranch: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
}, z.core.$strict>;
/** Formats a Zod validation error into a concise, secret-free message for the model. */
export declare function formatGitLabValidationError(error: z.ZodError, action?: unknown): string;
export declare const gitlabResultSchema: z.ZodObject<{
    action: z.ZodString;
    items: z.ZodArray<z.ZodObject<{
        kind: z.ZodEnum<{
            project: "project";
            file: "file";
            branch: "branch";
            issue: "issue";
            tree_entry: "tree_entry";
            commit: "commit";
            merge_request: "merge_request";
            pipeline: "pipeline";
            job: "job";
            note: "note";
            blob: "blob";
        }>;
        id: z.ZodOptional<z.ZodUnion<readonly [z.ZodNumber, z.ZodString]>>;
        iid: z.ZodOptional<z.ZodNumber>;
        projectId: z.ZodOptional<z.ZodNumber>;
        title: z.ZodOptional<z.ZodString>;
        path: z.ZodOptional<z.ZodString>;
        state: z.ZodOptional<z.ZodString>;
        excerpt: z.ZodOptional<z.ZodString>;
        url: z.ZodOptional<z.ZodString>;
        labels: z.ZodOptional<z.ZodArray<z.ZodString>>;
        ref: z.ZodOptional<z.ZodString>;
        sha: z.ZodOptional<z.ZodString>;
        size: z.ZodOptional<z.ZodNumber>;
        sourceBranch: z.ZodOptional<z.ZodString>;
        targetBranch: z.ZodOptional<z.ZodString>;
        updatedAt: z.ZodOptional<z.ZodString>;
        contentStatus: z.ZodOptional<z.ZodEnum<{
            binary: "binary";
            text: "text";
            too_large: "too_large";
        }>>;
        contentTruncated: z.ZodOptional<z.ZodBoolean>;
        startLine: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>>;
    truncated: z.ZodBoolean;
    nextPage: z.ZodOptional<z.ZodNumber>;
}, z.core.$strict>;
export type BotGitLabResult = z.infer<typeof gitlabResultSchema>;
export declare function executeGitLabAction(params: {
    request: BotConnectorApiRequest;
    token: string;
    action: BotGitLabAction;
    signal: AbortSignal;
    origin?: string;
    approved?: boolean;
}): Promise<BotGitLabResult>;
export declare function probeGitLabConnection(params: {
    request: BotConnectorApiRequest;
    token: string;
    signal: AbortSignal;
}): Promise<void>;
export type GitLabIssueComment = Extract<BotGitLabWriteAction, {
    action: "comment_issue";
}>;
export type GitLabSession = {
    request: BotConnectorApiRequest;
    token: string;
    signal: AbortSignal;
};
export declare function gitlabProjectMatches(session: GitLabSession, id: number, path: string): Promise<boolean>;
export declare function gitlabIssueSnapshot(session: GitLabSession, action: GitLabIssueComment, requireCommentAccess?: boolean): Promise<{
    projectId: number;
    path: string;
    visibility: string;
    issues: string;
    issueId: number;
    iid: number;
    confidential: boolean;
    updatedAt: string;
    authorId: number;
}>;
export type GitLabIssueTarget = Awaited<ReturnType<typeof gitlabIssueSnapshot>>;
export declare function inspectGitlabIssueNote(session: GitLabSession, target: GitLabIssueTarget, noteId: number, bodyDigest: string): Promise<boolean>;
