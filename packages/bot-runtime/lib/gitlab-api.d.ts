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
