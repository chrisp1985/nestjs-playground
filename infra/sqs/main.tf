
terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "eu-west-2"
}

resource "aws_sqs_queue" "scouting_dlq" {
  name = "nestjs-playground-scouting-dlq"
}

resource "aws_sqs_queue" "scouting" {
  name                       = "nestjs-playground-scouting"
  visibility_timeout_seconds = 60
  receive_wait_time_seconds  = 20

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.scouting_dlq.arn
    maxReceiveCount     = 3
  })
}

resource "aws_sqs_queue" "document_ingestion_dlq" {
  name                      = "nestjs-playground-document-ingestion-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "document_ingestion" {
  name                       = "nestjs-playground-document-ingestion"
  visibility_timeout_seconds = 300
  message_retention_seconds  = 345600
  receive_wait_time_seconds  = 20
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.document_ingestion_dlq.arn
    maxReceiveCount     = 5
  })
}

output "scouting_queue_url" {
  value = aws_sqs_queue.scouting.url
}

output "scouting_dlq_url" {
  value = aws_sqs_queue.scouting_dlq.url
}

output "document_ingestion_queue_url" {
  value = aws_sqs_queue.document_ingestion.url
}

output "document_ingestion_dlq_url" {
  value = aws_sqs_queue.document_ingestion_dlq.url
}

data "aws_s3_bucket" "documents_raw" {
  bucket = "nestjs-playground-documents-raw-players-service"
}

data "aws_caller_identity" "current" {}

resource "aws_sqs_queue_policy" "document_ingestion" {
  queue_url = aws_sqs_queue.document_ingestion.url

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "AllowS3DocumentEvents"
        Effect = "Allow"

        Principal = {
          Service = "s3.amazonaws.com"
        }

        Action   = "sqs:SendMessage"
        Resource = aws_sqs_queue.document_ingestion.arn

        Condition = {
          ArnEquals = {
            "aws:SourceArn" = data.aws_s3_bucket.documents_raw.arn
          }
          StringEquals = {
            "aws:SourceAccount" = data.aws_caller_identity.current.account_id
          }
        }
      }
    ]
  })
}

resource "aws_s3_bucket_notification" "documents_raw" {
  bucket = data.aws_s3_bucket.documents_raw.id

  queue {
    id            = "document-ingestion"
    queue_arn     = aws_sqs_queue.document_ingestion.arn
    events        = ["s3:ObjectCreated:*"]
    filter_suffix = ".pdf"
  }

  depends_on = [
    aws_sqs_queue_policy.document_ingestion
  ]
}

resource "aws_sqs_queue" "agent_execution_dlq" {
  name                      = "nestjs-playground-agent-execution-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "agent_execution" {
  name                       = "nestjs-playground-agent-execution"
  visibility_timeout_seconds = 300
  message_retention_seconds  = 345600
  receive_wait_time_seconds  = 20
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.agent_execution_dlq.arn
    maxReceiveCount     = 3
  })
}

output "agent_execution_queue_url" {
  value = aws_sqs_queue.agent_execution.url
}

output "agent_execution_dlq_url" {
  value = aws_sqs_queue.agent_execution_dlq.url
}