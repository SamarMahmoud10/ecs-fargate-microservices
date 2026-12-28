# Containerized Microservices with ECS Fargate and Service Discovery

AWS Solutions Architect Associate (SAA) graduation project: a design that splits a monolithic Node.js application into three microservices (**Auth**, **Orders**, **Notifications**) running on Amazon ECS Fargate across two Availability Zones.

> **Project status:** the AWS architecture is a **design and has not been deployed**. The repository includes a simplified local version of the services that runs with Docker Compose. See [What is implemented](#what-is-implemented).

![Solution architecture](assets/ecs-fargate-microservices.png)

## Contents

- [Problem and solution](#problem-and-solution)
- [Architecture](#architecture)
- [AWS services and design decisions](#aws-services-and-design-decisions)
- [Networking and security](#networking-and-security)
- [Availability and scaling](#availability-and-scaling)
- [CI/CD and blue/green deployment](#cicd-and-bluegreen-deployment)
- [Observability](#observability)
- [What is implemented](#what-is-implemented)
- [Run locally](#run-locally)
- [Deployment plan](#deployment-plan)
- [Cost considerations](#cost-considerations)
- [Limitations and future work](#limitations-and-future-work)

## Problem and solution

In a monolith, all features are built, deployed and scaled together, so one faulty release or one busy feature affects the whole application.

This design separates it into three services that can be deployed and scaled independently:

| Service | Responsibility | Public path |
|---|---|---|
| Auth | Login and session tokens | `/api/auth` |
| Orders | Create and list orders | `/api/orders` |
| Notifications | Record and list notifications | `/api/notifications` |

## Architecture

### Request flow

1. The user sends an HTTPS request to the Application Load Balancer (ALB), which sits in the public subnets and is reached through the Internet Gateway.
2. The ALB routes the request by path to the matching Fargate service in the private subnets.
3. Auth stores the session token in ElastiCache for Redis. Orders and Notifications read it to verify the user.
4. Orders saves the order in Amazon RDS.
5. Orders calls Notifications directly, using its AWS Cloud Map DNS name.

## AWS services and design decisions

| Service | Role | Why this choice |
|---|---|---|
| ECS Fargate | Runs the containers | No EC2 instances to patch or size |
| Amazon ECR | Private image registry, scan on push | Integrated with ECS and IAM |
| Application Load Balancer | Single entry point, path-based routing | Layer 7 routing to several services |
| AWS Cloud Map | Service discovery | Services use stable DNS names instead of task IPs |
| ElastiCache (Redis) | Shared session store | Keeps the containers stateless |
| Amazon RDS (Multi-AZ) | Order data | Managed relational database with automatic failover |
| Secrets Manager | Database credentials and API keys | No secrets in code or images |
| NAT Gateway | Outbound access for private tasks | Tasks need no public IP |
| CodePipeline, CodeBuild, CodeDeploy | CI/CD | Automated blue/green releases with rollback |
| AWS X-Ray | Distributed tracing | Service map and latency per service |
| Amazon CloudWatch | Logs, metrics, alarms | Monitoring and rollback triggers |

**Trade-off:** Fargate usually costs more per vCPU than well-utilized EC2 instances, but it removes server management. Microservices also add network calls and operational complexity compared with a monolith.

## Networking and security

- **VPC** `10.0.0.0/16` with a public and a private subnet in each of two Availability Zones.
- Only the ALB and NAT Gateways are in public subnets. Tasks, Redis and RDS are private.
- HTTPS terminates at the ALB using an AWS Certificate Manager certificate.

| Security group | Allows inbound from |
|---|---|
| ALB | Internet on 443 |
| ECS tasks | ALB on 3000; other tasks in the same group on 3000 |
| Redis | ECS tasks on 6379 |
| RDS | Orders tasks on 3306 (MySQL) or 5432 (PostgreSQL) |

Because only Orders may reach RDS, the Orders service also gets its own additional security group, which is the source in the RDS rule.

**IAM:** the *task execution role* lets ECS pull images, write logs and read the referenced secrets. Each service has a separate *task role* with only the permissions its code needs.

The ALB forwards only the public paths. The `/internal/notify` endpoint is used for service-to-service calls only.

## Availability and scaling

- Each service runs at least two tasks, spread across both Availability Zones.
- The ALB health checks `/health`. ECS replaces unhealthy tasks.
- RDS has a synchronous standby, and Redis has a replica with automatic failover.
- One NAT Gateway per Availability Zone avoids a cross-zone dependency.
- **Auto Scaling:** target tracking on average CPU (proposed target 60%, minimum 2 and maximum 6 tasks per service). These values should be tuned with load testing.

## CI/CD and blue/green deployment

1. A push to GitHub starts CodePipeline.
2. CodeBuild builds the Docker images and pushes them to ECR.
3. CodeDeploy starts a new (green) task set behind a second target group.
4. After health checks pass, the ALB shifts traffic from blue to green.
5. If health checks or CloudWatch alarms fail, CodeDeploy rolls traffic back to blue.

Each service has its own pair of target groups, so it can be released independently.

## Observability

- Container logs go to CloudWatch Logs.
- Alarms: ALB 5xx errors, unhealthy targets, ECS CPU and memory, RDS storage and connections.
- X-Ray traces requests across services (requires instrumentation in the code and a collector sidecar).

## What is implemented

| AWS component | Local equivalent |
|---|---|
| ECS Fargate tasks | Docker containers |
| ALB path routing | Nginx |
| Cloud Map | Docker network DNS names |
| ElastiCache | Redis container |
| Secrets Manager | `.env` file (not committed) |
| RDS | Not included: orders are stored in Redis for simplicity |

ECR, CI/CD, X-Ray, CloudWatch and Auto Scaling are **design only**.

The three Node.js services were tested directly with Node.js and Redis (login, create order, receive notification). That test did not cover Docker Compose or Nginx.

### Repository structure

```
ecs-fargate-microservices/
├── README.md
├── assets/
│   └── ecs-fargate-microservices.png
├── services/
│   ├── auth/
│   ├── orders/
│   └── notifications/
├── nginx/nginx.conf
├── docker-compose.yml
├── .env.example
└── .gitignore
```

## Run locally

Requirements: Docker with Docker Compose. The commands below use a Bash shell (Git Bash on Windows).

```bash
cp .env.example .env
docker compose up --build
```

In a second terminal:

```bash
# Log in and copy the returned token
curl -X POST localhost:8080/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"demo","password":"change-me"}'

TOKEN=paste-token-here

# Create an order
curl -X POST localhost:8080/api/orders \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"item":"book"}'

# List orders and notifications
curl localhost:8080/api/orders -H "Authorization: Bearer $TOKEN"
curl localhost:8080/api/notifications -H "Authorization: Bearer $TOKEN"
```

Stop with `docker compose down`.

## Deployment plan

These are the high-level steps for a future AWS deployment.

1. Create the VPC, subnets, route tables, Internet Gateway, NAT Gateways and security groups.
2. Create RDS, ElastiCache and the secrets in Secrets Manager.
3. Create the ECR repositories and push the images.
4. Create the ECS cluster, IAM roles, task definitions and Cloud Map namespace.
5. Create the ALB, listener rules and target groups.
6. Create the ECS services and Auto Scaling policies.
7. Set up CodePipeline, CodeBuild and CodeDeploy.
8. Add CloudWatch alarms and X-Ray.

To avoid ongoing charges after testing, delete the ECS services, load balancer, NAT Gateways, databases, cache and unused images and snapshots.

## Cost considerations

The main cost drivers are the NAT Gateways, ALB, running Fargate tasks, Multi-AZ RDS and ElastiCache nodes. Most of these charge even with no traffic. For a development environment, use one NAT Gateway, single-AZ databases and fewer tasks. Estimate real costs with the [AWS Pricing Calculator](https://calculator.aws/).

## Limitations and future work

- Add a real database to the Orders service.
- Replace the single demo user with real user management.
- Add automated tests and input validation.
- Write Infrastructure as Code (CloudFormation or Terraform).
- Publish notifications asynchronously (for example with Amazon SQS) so they are not lost if the service is down.
- Add AWS WAF in front of the ALB.
